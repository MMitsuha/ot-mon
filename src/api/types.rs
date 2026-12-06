use serde::{Deserialize, Serialize};

// ---- 设备 PPPoE 状态响应 ----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PppoeStatusResponse {
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub sn: String,
    #[serde(default)]
    pub forwarding: bool,
    #[serde(default)]
    pub runmode: String,
    #[serde(default)]
    pub errcode: i32,
    #[serde(default)]
    pub totalline: i32,
    #[serde(default)]
    pub convergeline: i32,
    #[serde(default)]
    pub connectedline: i32,
    #[serde(default)]
    pub errmsg: String,
    /// 设备错误信封字段。鉴权失败等情况下该接口返回
    /// `{"code":10016,"message":"登录过期，请重新登录"}`,正常状态响应不含 code/message。
    /// code 为 `Some(非0)` 表示这是错误响应而非真实状态,不能当成"空的成功响应"入库。
    #[serde(default)]
    pub code: Option<i32>,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub ipv6: String,
    #[serde(default)]
    pub recordtime: i64,
    #[serde(default)]
    pub redialtime: String,
    #[serde(default)]
    pub multidial: Vec<DialStatus>,
    #[serde(default)]
    pub trafficmode: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DialStatus {
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub proto: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub vlanid: i32,
    #[serde(default)]
    pub bandwidth: i32,
    #[serde(default)]
    pub dialnumber: i32,
    #[serde(default)]
    pub nic: String,
    #[serde(default)]
    pub macaddr: String,
    #[serde(default)]
    pub macconf: String,
    #[serde(default)]
    pub ipaddr: String,
    #[serde(default)]
    pub netmask: String,
    #[serde(default)]
    pub gateway: String,
    #[serde(default)]
    pub disable: bool,
    #[serde(default)]
    pub dns1: String,
    #[serde(default)]
    pub dns2: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub statustime: i64,
    #[serde(default)]
    pub errcode: i32,
    #[serde(default)]
    pub errmsg: String,
    /// 设备上报的实时上行速率 (字节/秒)。用 `Option` 区分"没上报"和"上报 0"，
    /// 没上报的固件不能触发低速探测。
    #[serde(default)]
    pub upspeed: Option<i64>,
    #[serde(default)]
    pub downspeed: i64,
    #[serde(default)]
    pub sentbytes: String,
    #[serde(default)]
    pub recvbytes: String,
    #[serde(default)]
    pub logicnic: String,
    #[serde(default)]
    pub practicnic: String,
    #[serde(default)]
    pub updatetime: i64,
    #[serde(default)]
    pub lineid: i32,
    #[serde(default)]
    pub magicid: i32,
    #[serde(default)]
    pub netcfg: bool,
    #[serde(default)]
    pub kepthost: bool,
    #[serde(default)]
    pub staticipv6: bool,
    #[serde(default)]
    pub netns: String,
    #[serde(default)]
    pub maxinterval: i32,
    #[serde(default)]
    pub bandlimit: i64,
    #[serde(default)]
    pub qinq: String,
    #[serde(default)]
    pub mtu: i32,
    #[serde(default)]
    pub modifiedtime: String,
    #[serde(default)]
    pub acname: String,
    #[serde(default)]
    pub servicename: String,
}

impl DialStatus {
    pub fn is_connected(&self) -> bool {
        self.status == "connected"
    }

    /// 是否属于需要重拨的断线: 未连接且已有 MAC 地址。
    pub fn needs_relogin(&self) -> bool {
        !self.is_connected() && !self.macaddr.is_empty()
    }

    /// 已连接, 但设备上报的实时上行速率低于 `threshold` 字节/秒。
    /// 这只是出网探测的触发条件, 线路是否真的不可用由探测结果决定。
    /// 没有上报 `upspeed` 的固件不参与判定。
    pub fn is_upspeed_low(&self, threshold: u64) -> bool {
        self.is_connected()
            && !self.disable
            && threshold > 0
            && self
                .upspeed
                .is_some_and(|speed| (speed.max(0) as u64) < threshold)
    }

    /// 线路身份标识。部分固件 (xymm) 不返回 `tag`,此时回退到 `lineid`,
    /// 避免多条线路在断线计数里都用空 tag 撞同一个 key。
    pub fn line_key(&self) -> String {
        if self.tag.is_empty() {
            format!("line{}", self.lineid)
        } else {
            self.tag.clone()
        }
    }
}

// ---- Srun API ----

#[derive(Debug, Deserialize)]
pub struct SrunApiResponse<T> {
    pub success: bool,
    pub data: Option<T>,
    pub error: Option<SrunApiError>,
}

#[derive(Debug, Deserialize, Clone)]
pub struct SrunApiError {
    pub code: String,
    pub message: String,
    pub field: Option<String>,
}

impl SrunApiError {
    /// 上游遇到临时接口清理失败时明确要求不要自动重试。
    pub fn requires_manual_intervention(&self) -> bool {
        matches!(
            self.code.as_str(),
            "cleanup_failed_after_success" | "operation_failed_cleanup_incomplete"
        )
    }
}

impl std::fmt::Display for SrunApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} (code={}", self.message, self.code)?;
        if let Some(field) = &self.field {
            write!(f, ", field={field}")?;
        }
        write!(f, ")")
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SrunLoginData {
    pub ip: String,
    pub username: String,
    pub mac: Option<String>,
}

// ---- Srun Random Login ----

#[derive(Debug, Serialize)]
pub struct SrunRandomLoginRequest {
    pub parent_interface: String,
    pub count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub userinfo_path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SrunRandomLoginBatchResult {
    pub requested: u32,
    pub attempted: u32,
    pub succeeded: u32,
    pub failed: u32,
    pub stopped_reason: Option<String>,
    pub results: Vec<SrunRandomLoginResult>,
}

#[derive(Debug, Deserialize, Clone)]
pub struct SrunRandomLoginResult {
    pub mac: String,
    pub success: bool,
    pub data: Option<SrunLoginData>,
    pub error: Option<SrunApiError>,
}

// ---- 网络配置上传 ----
//
// 设备 set_dhcp_conf 接口对每条线路接受两种条目格式:
//   * 精简 (Minimal): 仅 {vlanid, nic, macaddr, qinq} —— 用于"上传全新配置"或
//     "修改某条线路 MAC"。被这种条目覆盖的线路会按设备默认值重建。
//   * 完整 (Full):    含 32 个字段 —— 用于保留某条线路当前的全部配置。
//
// 三种业务场景:
//   * 全量重拨 (relogin_all)            -> 全部条目用 Minimal (= text.json)
//   * 断线重拨 (relogin_disconnected)   -> 修改的线路用 Minimal,其余 Full (= text2.json)
//   * 无修改保存                         -> 全部条目用 Full (= text1.json,本程序不主动产生)

/// 精简条目: 仅 vlanid / nic / macaddr / qinq, 字段顺序需与设备协议一致
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkLineMinimal {
    pub vlanid: i32,
    pub nic: String,
    pub macaddr: String,
    pub qinq: String,
}

impl NetworkLineMinimal {
    pub fn new(nic: &str, macaddr: &str) -> Self {
        Self {
            vlanid: 0,
            nic: nic.to_string(),
            macaddr: macaddr.to_string(),
            qinq: String::new(),
        }
    }
}

/// 一条线路条目: 精简或完整
#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum NetworkLineEntry {
    Minimal(NetworkLineMinimal),
    Full(Box<NetworkLineConfig>),
}

impl From<NetworkLineMinimal> for NetworkLineEntry {
    fn from(v: NetworkLineMinimal) -> Self {
        NetworkLineEntry::Minimal(v)
    }
}

impl From<NetworkLineConfig> for NetworkLineEntry {
    fn from(v: NetworkLineConfig) -> Self {
        NetworkLineEntry::Full(Box::new(v))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkLineConfig {
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub proto: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub acname: String,
    #[serde(default)]
    pub servicename: String,
    #[serde(default)]
    pub vlanid: i32,
    #[serde(default)]
    pub qinq: String,
    #[serde(default)]
    pub bandwidth: i32,
    #[serde(default)]
    pub bandlimit: i64,
    #[serde(default)]
    pub maxinterval: i32,
    #[serde(default)]
    pub dialnumber: i32,
    pub nic: String,
    pub macaddr: String,
    #[serde(default)]
    pub ipaddr: String,
    #[serde(default)]
    pub netmask: String,
    #[serde(default)]
    pub gateway: String,
    #[serde(default)]
    pub dns1: String,
    #[serde(default)]
    pub dns2: String,
    #[serde(default)]
    pub ipaddr6: String,
    #[serde(default)]
    pub gateway6: String,
    #[serde(default)]
    pub prefixlen6: i32,
    #[serde(default)]
    pub disable: bool,
    #[serde(default)]
    pub delaytime: i32,
    #[serde(default)]
    pub nodelay: bool,
    #[serde(default)]
    pub portid: i32,
    #[serde(default)]
    pub remotevtep: String,
    #[serde(default)]
    pub vtepipaddr: String,
    #[serde(default)]
    pub vtepnetmask: String,
    #[serde(default)]
    pub vni: i32,
    #[serde(default)]
    pub vport: i32,
    #[serde(default)]
    pub modifiedtime: String,
}

impl NetworkLineConfig {
    /// 从现有 DialStatus 构建保持原貌的完整条目 (用于 relogin_disconnected 中未变动的线路)
    pub fn from_dial_status(d: &DialStatus) -> Self {
        Self {
            tag: String::new(),
            proto: d.proto.clone(),
            username: d.username.clone(),
            password: String::new(),
            acname: d.acname.clone(),
            servicename: d.servicename.clone(),
            vlanid: d.vlanid,
            qinq: d.qinq.clone(),
            bandwidth: d.bandwidth,
            bandlimit: d.bandlimit,
            maxinterval: 0,
            dialnumber: d.dialnumber,
            nic: d.nic.clone(),
            macaddr: d.macaddr.clone(),
            ipaddr: String::new(),
            netmask: String::new(),
            gateway: String::new(),
            dns1: String::new(),
            dns2: String::new(),
            ipaddr6: String::new(),
            gateway6: String::new(),
            prefixlen6: 0,
            disable: d.disable,
            delaytime: 0,
            nodelay: false,
            portid: 0,
            remotevtep: String::new(),
            vtepipaddr: String::new(),
            vtepnetmask: String::new(),
            vni: 0,
            vport: 0,
            modifiedtime: d.modifiedtime.clone(),
        }
    }
}

// ---- 设备登录信息响应 (/v1.0/login_info) ----

#[derive(Debug, Deserialize)]
pub struct LoginInfoResponse {
    #[serde(default)]
    pub code: i32,
    #[serde(default)]
    pub message: String,
    pub result: Option<LoginInfoResult>,
}

#[derive(Debug, Deserialize)]
pub struct LoginInfoResult {
    #[serde(default)]
    pub sn: String,
}

// ---- 设备硬件状态响应 (/v1.0/devices/status) ----

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HardwareStatusResponse {
    /// 设备错误信封字段。正常硬件状态响应不含 `code` / `message`。
    #[serde(default)]
    pub code: Option<i32>,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub nowtime: i64,
    #[serde(default)]
    pub cpu: Vec<CpuInfo>,
    #[serde(default)]
    pub mem: Vec<MemInfo>,
    #[serde(default)]
    pub disk: Option<DiskData>,
    #[serde(default)]
    pub io: Vec<serde_json::Value>,
    #[serde(default)]
    pub network: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CpuInfo {
    #[serde(default)]
    pub modelname: String,
    #[serde(default)]
    pub mhz: String,
    #[serde(default)]
    pub cores: i32,
    #[serde(default)]
    pub load1: String,
    #[serde(default)]
    pub load5: String,
    #[serde(default)]
    pub load15: String,
    #[serde(default)]
    pub usage: String,
    #[serde(default)]
    pub iowait: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemInfo {
    #[serde(default)]
    pub total: u64,
    #[serde(default)]
    pub free: u64,
    #[serde(default)]
    pub available: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskData {
    #[serde(default)]
    pub disk_info: Vec<DiskInfo>,
    #[serde(default)]
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskInfo {
    #[serde(default)]
    pub name: String,
    #[serde(rename = "type", default)]
    pub disk_type: String,
    #[serde(default)]
    pub raw_type: String,
    #[serde(default)]
    pub rand_read_iops: u64,
    #[serde(default)]
    pub rand_write_iops: u64,
    #[serde(default)]
    pub system_disk: bool,
    #[serde(default)]
    pub disk_status: i32,
    #[serde(default)]
    pub rand_read_bw: u64,
    #[serde(default)]
    pub rand_write_bw: u64,
    #[serde(default)]
    pub total: u64,
    #[serde(default)]
    pub used: u64,
    #[serde(default)]
    pub sn: String,
    #[serde(default)]
    pub err_msg: String,
}

// ---- 加密请求体 ----

#[derive(Debug, Serialize)]
pub struct EncryptedRequest {
    pub nonastr: String,
    pub timestamp: i64,
    pub account_info: String,
    pub key: String,
    pub sign: String,
}

#[cfg(test)]
mod tests {
    use super::{
        DialStatus, NetworkLineConfig, NetworkLineEntry, NetworkLineMinimal, SrunApiResponse,
        SrunRandomLoginBatchResult,
    };

    #[test]
    fn network_entries_serialize_in_device_field_order() {
        let minimal: NetworkLineEntry = NetworkLineMinimal::new("eth1", "02:11:22:33:44:55").into();
        assert_eq!(
            serde_json::to_string(&minimal).unwrap(),
            r#"{"vlanid":0,"nic":"eth1","macaddr":"02:11:22:33:44:55","qinq":""}"#
        );

        let line = DialStatus {
            tag: "wan1".to_string(),
            proto: "pppoe".to_string(),
            username: "user".to_string(),
            acname: "ac".to_string(),
            servicename: "svc".to_string(),
            vlanid: 7,
            qinq: "q".to_string(),
            bandwidth: 100,
            bandlimit: 200,
            maxinterval: 30,
            dialnumber: 2,
            nic: "eth0".to_string(),
            macaddr: "00:00:00:00:00:01".to_string(),
            ipaddr: "10.0.0.2".to_string(),
            gateway: "10.0.0.1".to_string(),
            dns1: "10.0.0.53".to_string(),
            disable: true,
            modifiedtime: "m".to_string(),
            ..DialStatus::default()
        };
        let full: NetworkLineEntry = NetworkLineConfig::from_dial_status(&line).into();
        // Kept lines carry their dial settings but reset tag, addresses and
        // maxinterval so the device re-dials them with fresh state.
        assert_eq!(
            serde_json::to_string(&full).unwrap(),
            concat!(
                r#"{"tag":"","proto":"pppoe","username":"user","password":"","acname":"ac","#,
                r#""servicename":"svc","vlanid":7,"qinq":"q","bandwidth":100,"bandlimit":200,"#,
                r#""maxinterval":0,"dialnumber":2,"nic":"eth0","macaddr":"00:00:00:00:00:01","#,
                r#""ipaddr":"","netmask":"","gateway":"","dns1":"","dns2":"","ipaddr6":"","#,
                r#""gateway6":"","prefixlen6":0,"disable":true,"delaytime":0,"nodelay":false,"#,
                r#""portid":0,"remotevtep":"","vtepipaddr":"","vtepnetmask":"","vni":0,"#,
                r#""vport":0,"modifiedtime":"m"}"#
            )
        );
    }

    #[test]
    fn deserializes_current_srun_random_login_response() {
        let response: SrunApiResponse<SrunRandomLoginBatchResult> = serde_json::from_str(
            r#"{
                "success": true,
                "data": {
                    "requested": 2,
                    "attempted": 2,
                    "succeeded": 1,
                    "failed": 1,
                    "results": [
                        {
                            "mac": "02:11:22:33:44:55",
                            "success": true,
                            "data": {
                                "ip": "10.0.0.8",
                                "username": "campus-user-1",
                                "mac": "02:11:22:33:44:55"
                            }
                        },
                        {
                            "mac": "02:66:77:88:99:aa",
                            "success": false,
                            "error": {
                                "code": "authentication_failed",
                                "message": "The portal rejected the login request."
                            }
                        }
                    ]
                }
            }"#,
        )
        .unwrap();

        assert!(response.success);
        let batch = response.data.unwrap();
        assert_eq!(batch.requested, 2);
        assert_eq!(batch.attempted, 2);
        assert_eq!(batch.succeeded, 1);
        assert_eq!(batch.failed, 1);
        assert_eq!(batch.results.len(), 2);
        assert!(batch.results[0].success);
        assert_eq!(
            batch.results[0].data.as_ref().unwrap().username,
            "campus-user-1"
        );
        assert_eq!(
            batch.results[1].error.as_ref().unwrap().code,
            "authentication_failed"
        );
    }

    #[test]
    fn deserializes_structured_srun_error() {
        let response: SrunApiResponse<SrunRandomLoginBatchResult> = serde_json::from_str(
            r#"{
                "success": false,
                "error": {
                    "code": "validation_failed",
                    "message": "count must be between 1 and 100.",
                    "field": "count"
                }
            }"#,
        )
        .unwrap();

        assert!(!response.success);
        let error = response.error.unwrap();
        assert_eq!(error.code, "validation_failed");
        assert_eq!(error.field.as_deref(), Some("count"));
        assert_eq!(
            error.to_string(),
            "count must be between 1 and 100. (code=validation_failed, field=count)"
        );
    }

    #[test]
    fn identifies_cleanup_errors_as_unsafe_to_retry() {
        let response: SrunApiResponse<SrunRandomLoginBatchResult> = serde_json::from_str(
            r#"{
                "success": true,
                "data": {
                    "requested": 1,
                    "attempted": 1,
                    "succeeded": 0,
                    "failed": 1,
                    "stopped_reason": "Temporary-interface cleanup failed.",
                    "results": [{
                        "mac": "02:11:22:33:44:55",
                        "success": false,
                        "error": {
                            "code": "cleanup_failed_after_success",
                            "message": "Check the server logs and network state."
                        }
                    }]
                }
            }"#,
        )
        .unwrap();

        let error = response.data.unwrap().results.remove(0).error.unwrap();
        assert!(error.requires_manual_intervention());
    }

    fn line(status: &str, macaddr: &str, upspeed: Option<i64>) -> DialStatus {
        DialStatus {
            status: status.to_string(),
            macaddr: macaddr.to_string(),
            upspeed,
            ..DialStatus::default()
        }
    }

    #[test]
    fn relogin_only_covers_offline_lines_with_a_mac() {
        let mac = "00:00:00:00:00:01";

        assert!(line("disconnected", mac, None).needs_relogin());
        assert!(line("connecting", mac, None).needs_relogin());
        // A connected line is never relogged on its own: its slow speed only
        // triggers an outbound probe.
        assert!(!line("connected", mac, Some(224)).needs_relogin());
        assert!(!line("connected", mac, Some(0)).needs_relogin());
        assert!(!line("disconnected", "", None).needs_relogin());
    }

    #[test]
    fn low_upspeed_needs_a_connected_line_and_a_reported_speed() {
        const DEAD: u64 = 10 * 1024;

        assert!(line("connected", "m", Some(224)).is_upspeed_low(DEAD));
        assert!(line("connected", "m", Some(968)).is_upspeed_low(DEAD));
        assert!(line("connected", "m", Some(0)).is_upspeed_low(DEAD));
        assert!(!line("connected", "m", Some(DEAD as i64)).is_upspeed_low(DEAD));
        assert!(!line("connected", "m", Some(5_000_000)).is_upspeed_low(DEAD));
        // A firmware without the field must not be probed every round.
        assert!(!line("connected", "m", None).is_upspeed_low(DEAD));
        // Disconnected or administratively disabled lines are not idle lines.
        assert!(!line("disconnected", "m", Some(0)).is_upspeed_low(DEAD));
        let mut disabled = line("connected", "m", Some(0));
        disabled.disable = true;
        assert!(!disabled.is_upspeed_low(DEAD));
        // `0` turns the slow-speed trigger off.
        assert!(!line("connected", "m", Some(0)).is_upspeed_low(0));
    }
}
