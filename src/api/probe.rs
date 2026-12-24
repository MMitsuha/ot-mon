//! 出网探测: SSH 登录设备, 从每条 PPPoE 线路接口查询公网 IP。
//!
//! 设备状态里的 `upspeed` 只能说明线路当前有没有跑量; 线路暂时空闲时它同样
//! 接近 0。这里沿用 pcdn_check.py 的做法: 用 curl 绑定线路接口访问公网 IP
//! 查询服务, 拿不到有效公网 IPv4 的线路才算真正不可用。

use crate::api::types::DialStatus;
use crate::config::ProbeConfig;
use russh::client;
use russh::keys::PublicKeyOrCertificate;
use std::fmt;
use std::future::Future;
use std::net::Ipv4Addr;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

/// 已连接线路查不到公网 IP 的原因, 与 pcdn_check.py 的判定一致。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NoPublicIp {
    /// 线路接口没有 IPv4 地址。
    MissingAddress,
    /// 线路完全不通, 外网连接全部失败。
    Unreachable,
    /// 能连外网, 但所有 IP 查询服务都没有返回有效公网 IP
    /// (被劫持 / 跳转到提示页 / 服务异常)。参数是探测时的 HTTP 状态码。
    NoEcho(String),
}

impl fmt::Display for NoPublicIp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingAddress => write!(f, "线路接口没有 IPv4 地址"),
            Self::Unreachable => write!(f, "线路不通，外网连接全部失败"),
            Self::NoEcho(code) if code.is_empty() || code == "000" => write!(
                f,
                "能连外网，但所有 IP 查询服务都没有返回有效公网 IP（可能被劫持或跳转到提示页）"
            ),
            Self::NoEcho(code) => write!(
                f,
                "能连外网，但所有 IP 查询服务都没有返回有效公网 IP（可能被劫持或跳转到提示页，HTTP {code}）"
            ),
        }
    }
}

/// 一条待探测的线路。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeTarget {
    /// 结果按输入顺序返回，保留线路标识以便对应回原线路。
    pub key: String,
    /// `macvlan4vrN` 之类的线路接口名; 为空时由设备按 `ipaddr` 查找。
    pub interface: String,
    pub ipaddr: String,
}

impl From<&DialStatus> for ProbeTarget {
    fn from(line: &DialStatus) -> Self {
        Self {
            key: line.line_key(),
            interface: if line.practicnic.is_empty() {
                line.logicnic.clone()
            } else {
                line.practicnic.clone()
            },
            ipaddr: line.ipaddr.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProbeOutcome {
    /// 线路查到了公网 IP, 判定正常 (即使当前没有跑量)。
    PublicIp(String),
    NoPublicIp(NoPublicIp),
}

#[derive(Debug, thiserror::Error)]
pub enum ProbeError {
    #[error("SSH 连接失败: {0}")]
    Connect(String),
    #[error("SSH 认证失败: {0}")]
    Auth(String),
    #[error("SSH 会话失败: {0}")]
    Session(String),
    #[error("出网探测超时")]
    Timeout,
    #[error("设备没有返回可解析的探测结果{0}")]
    Protocol(String),
}

/// 一次探测的结果, 与输入的目标一一对应; `None` 表示设备没有返回该线路。
pub type ProbeResults = Vec<Option<ProbeOutcome>>;

pub type ProbeFuture<'a> =
    Pin<Box<dyn Future<Output = Result<ProbeResults, ProbeError>> + Send + 'a>>;

/// 出网探测客户端。`AppContext` 以 trait 对象持有它, 测试可以替换成假实现。
pub trait ProbeClient: Send + Sync {
    fn enabled(&self) -> bool;

    fn probe<'a>(&'a self, device_ip: &'a str, targets: &'a [ProbeTarget]) -> ProbeFuture<'a>;
}

pub struct OutboundProbe {
    config: ProbeConfig,
}

impl OutboundProbe {
    pub fn new(config: ProbeConfig) -> Self {
        Self { config }
    }

    fn script(&self, targets: &[ProbeTarget]) -> String {
        let mut script = String::from(SCRIPT_HEAD);
        script.push_str("SVCS=(");
        for service in &self.config.echo_services {
            script.push_str(&shell_quote(service));
            script.push(' ');
        }
        script.push_str(")\n");
        script.push_str(SCRIPT_BODY);
        for (index, target) in targets.iter().enumerate() {
            script.push_str(&format!(
                "probe {} {} {} &\n",
                index,
                shell_quote(&target.interface),
                shell_quote(&target.ipaddr),
            ));
        }
        script.push_str("wait\n");
        script
    }
}

impl ProbeClient for OutboundProbe {
    fn enabled(&self) -> bool {
        self.config.enabled
    }

    fn probe<'a>(&'a self, device_ip: &'a str, targets: &'a [ProbeTarget]) -> ProbeFuture<'a> {
        Box::pin(async move {
            if targets.is_empty() {
                return Ok(Vec::new());
            }
            let script = self.script(targets);
            let run = run_script(
                device_ip,
                self.config.port,
                &self.config.username,
                &self.config.password,
                &script,
            );
            let output = tokio::time::timeout(Duration::from_secs(self.config.timeout_secs), run)
                .await
                .map_err(|_| ProbeError::Timeout)??;
            parse_results(&output, targets.len())
        })
    }
}

/// Runs the probe script on the device and returns its stdout.
async fn run_script(
    device_ip: &str,
    port: u16,
    username: &str,
    password: &str,
    script: &str,
) -> Result<String, ProbeError> {
    let config = Arc::new(client::Config {
        inactivity_timeout: Some(Duration::from_secs(60)),
        ..Default::default()
    });
    let mut session = client::connect(config, (device_ip, port), AcceptAnyHostKey)
        .await
        .map_err(|error| ProbeError::Connect(error.to_string()))?;

    let auth = session
        .authenticate_password(username, password)
        .await
        .map_err(|error| ProbeError::Auth(error.to_string()))?;
    if !auth.success() {
        return Err(ProbeError::Auth("用户名或密码被拒绝".to_string()));
    }

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|error| ProbeError::Session(error.to_string()))?;
    channel
        .exec(true, "bash -s")
        .await
        .map_err(|error| ProbeError::Session(error.to_string()))?;
    channel
        .data(script.as_bytes())
        .await
        .map_err(|error| ProbeError::Session(error.to_string()))?;
    channel
        .eof()
        .await
        .map_err(|error| ProbeError::Session(error.to_string()))?;

    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut exit_status = None;
    while let Some(message) = channel.wait().await {
        match message {
            russh::ChannelMsg::Data { data } => stdout.extend_from_slice(&data),
            russh::ChannelMsg::ExtendedData { data, ext: 1 } => stderr.extend_from_slice(&data),
            russh::ChannelMsg::ExitStatus {
                exit_status: status,
            } => exit_status = Some(status),
            _ => {}
        }
    }
    let _ = session
        .disconnect(russh::Disconnect::ByApplication, "", "")
        .await;

    let stdout = String::from_utf8_lossy(&stdout).into_owned();
    if stdout.trim().is_empty() {
        let stderr = String::from_utf8_lossy(&stderr);
        let status = exit_status.map_or_else(|| "未知".to_string(), |status| status.to_string());
        return Err(ProbeError::Protocol(format!(
            " (退出状态 {status}{})",
            if stderr.trim().is_empty() {
                String::new()
            } else {
                format!(": {}", stderr.trim())
            }
        )));
    }
    Ok(stdout)
}

struct AcceptAnyHostKey;

impl client::Handler for AcceptAnyHostKey {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        // 设备都在内网, 且多数固件没有可用的主机密钥。与 pcdn_check.py 的
        // AutoAddPolicy 一致, 这里不校验主机密钥。
        Ok(true)
    }
}

fn parse_results(output: &str, expected: usize) -> Result<ProbeResults, ProbeError> {
    let mut results = vec![None; expected];
    for line in output.lines() {
        let mut fields = line.split('\t');
        let Some(index) = fields
            .next()
            .and_then(|value| value.trim().parse::<usize>().ok())
        else {
            continue;
        };
        if index >= expected {
            continue;
        }
        let status = fields.next().unwrap_or_default();
        let detail = fields.next().unwrap_or_default().trim();
        let outcome = match status {
            "OK" if detail.parse::<Ipv4Addr>().is_ok() => {
                ProbeOutcome::PublicIp(detail.to_string())
            }
            "NOADDR" => ProbeOutcome::NoPublicIp(NoPublicIp::MissingAddress),
            "NONET" => ProbeOutcome::NoPublicIp(NoPublicIp::Unreachable),
            _ => {
                let Some(code) = status.strip_prefix("NOECHO:") else {
                    continue;
                };
                ProbeOutcome::NoPublicIp(NoPublicIp::NoEcho(code.to_string()))
            }
        };
        results[index] = Some(outcome);
    }
    if results.iter().all(Option::is_none) {
        return Err(ProbeError::Protocol(String::new()));
    }
    Ok(results)
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

const SCRIPT_HEAD: &str = r#"export PATH=$PATH:/sbin:/usr/sbin:/usr/local/sbin
export LC_ALL=C LANG=C
"#;

/// 远端脚本: 每条线路绑定自己的接口访问 IP 查询服务, 结果按
/// `序号<TAB>状态<TAB>详情` 输出。状态为 OK / NOADDR / NONET / NOECHO:<code>。
const SCRIPT_BODY: &str = r#"
is_private() {
  case "$1" in
    10.*|127.*|192.168.*|169.254.*|0.*) return 0;;
    172.1[6-9].*|172.2[0-9].*|172.3[01].*) return 0;;
    100.6[4-9].*|100.[7-9][0-9].*|100.1[01][0-9].*|100.12[0-7].*) return 0;;
  esac
  return 1
}
iface_for_ip() {
  ip -4 -o addr show 2>/dev/null |
    awk -v ip="$1" '{ n = $2; sub(/:$/, "", n); sub(/@.*/, "", n); a = $4; sub(/\/.*/, "", a); if (a == ip) { print n; exit } }'
}
probe() {
  idx=$1; iface=$2; ip=$3
  iface=${iface%%@*}
  [ -n "$iface" ] || iface=$(iface_for_ip "$ip")
  if [ -z "$iface" ]; then printf '%s\tNOADDR\t\n' "$idx"; return; fi
  bind=$iface
  curl -4 -s -o /dev/null --interface "$iface" --connect-timeout 2 --max-time 3 http://www.baidu.com 2>/dev/null
  [ $? -eq 45 ] && bind=$ip
  for svc in "${SVCS[@]}"; do
    body=$(curl -4 -s --interface "$bind" --connect-timeout 4 --max-time 7 -A curl "$svc" 2>/dev/null | head -c 600 | tr '\t\r\n' '   ')
    case "$body" in ''|*'<'*) continue;; esac
    pub=$(printf '%s' "$body" | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}' | head -1)
    if [ -n "$pub" ] && ! is_private "$pub"; then printf '%s\tOK\t%s\n' "$idx" "$pub"; return; fi
  done
  code=$(curl -4 -s -o /dev/null --interface "$bind" --connect-timeout 4 --max-time 7 -w '%{http_code}' http://www.baidu.com 2>/dev/null)
  if [ -z "$code" ] || [ "$code" = 000 ]; then printf '%s\tNONET\t\n' "$idx"; else printf '%s\tNOECHO:%s\t\n' "$idx" "$code"; fi
}
"#;

#[cfg(test)]
mod tests {
    use super::{
        NoPublicIp, OutboundProbe, ProbeError, ProbeOutcome, ProbeTarget, parse_results,
        shell_quote,
    };
    use crate::config::ProbeConfig;

    fn probe() -> OutboundProbe {
        OutboundProbe::new(ProbeConfig {
            enabled: true,
            username: "user".to_string(),
            password: "pass".to_string(),
            echo_services: vec![
                "http://myip.ipip.net".to_string(),
                "http://a'b.example/ip".to_string(),
            ],
            ..ProbeConfig::default()
        })
    }

    #[test]
    fn parses_ok_and_failure_results_by_index() {
        let output = "0\tOK\t183.157.180.153\n\
                      1\tNOECHO:200\t\n\
                      2\tNONET\t\n\
                      3\tNOADDR\t\n";
        let results = parse_results(output, 4).unwrap();
        assert_eq!(
            results,
            [
                Some(ProbeOutcome::PublicIp("183.157.180.153".to_string())),
                Some(ProbeOutcome::NoPublicIp(NoPublicIp::NoEcho(
                    "200".to_string()
                ))),
                Some(ProbeOutcome::NoPublicIp(NoPublicIp::Unreachable)),
                Some(ProbeOutcome::NoPublicIp(NoPublicIp::MissingAddress)),
            ]
        );
    }

    #[test]
    fn ignores_malformed_lines_and_keeps_missing_slots() {
        let output = "junk\n0\tOK\tnot-an-ip\n5\tOK\t1.1.1.1\n1\tOK\t218.72.85.102\n";
        let results = parse_results(output, 3).unwrap();
        assert_eq!(
            results,
            [
                None,
                Some(ProbeOutcome::PublicIp("218.72.85.102".to_string())),
                None,
            ]
        );
    }

    #[test]
    fn an_empty_result_is_a_protocol_error() {
        assert!(matches!(parse_results("", 2), Err(ProbeError::Protocol(_))));
    }

    #[test]
    fn script_embeds_targets_and_shell_quotes_them() {
        let targets = [
            ProbeTarget {
                key: "wan1".to_string(),
                interface: "macvlan4vr0".to_string(),
                ipaddr: "10.150.53.153".to_string(),
            },
            ProbeTarget {
                key: "wan2".to_string(),
                interface: String::new(),
                ipaddr: "10.150.107.166".to_string(),
            },
        ];
        let script = probe().script(&targets);
        assert!(script.contains("SVCS=('http://myip.ipip.net' 'http://a'\\''b.example/ip' )"));
        assert!(script.contains("probe 0 'macvlan4vr0' '10.150.53.153' &"));
        assert!(script.contains("probe 1 '' '10.150.107.166' &"));
        assert!(script.ends_with("wait\n"));
    }

    #[test]
    fn shell_quoting_handles_single_quotes() {
        assert_eq!(shell_quote("plain"), "'plain'");
        assert_eq!(shell_quote("a'b"), "'a'\\''b'");
    }
}
