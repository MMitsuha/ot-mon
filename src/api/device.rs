use crate::api::types::{
    EncryptedRequest, HardwareStatusResponse, LoginInfoResponse, PppoeStatusResponse,
};
use crate::error::{OtMonError, Result};
use md5::{Digest, Md5};
use reqwest::{Client, RequestBuilder};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct SetConfResponse {
    // A missing status code must not turn an unrelated JSON response into a
    // successful configuration upload.
    code: i32,
    #[serde(default)]
    message: String,
}

pub struct DeviceClient {
    client: Client,
}

impl DeviceClient {
    pub fn new() -> Self {
        Self {
            client: Client::builder()
                .timeout(std::time::Duration::from_secs(10))
                .build()
                .expect("创建 HTTP 客户端失败"),
        }
    }

    async fn send_json<T>(&self, device_ip: &str, request: RequestBuilder) -> Result<T>
    where
        T: DeserializeOwned,
    {
        let response = request
            .send()
            .await
            .map_err(|source| device_api_error(device_ip, source))?
            .error_for_status()
            .map_err(|source| device_api_error(device_ip, source))?;

        response
            .json::<T>()
            .await
            .map_err(|source| device_api_error(device_ip, source))
    }

    /// 获取设备 PPPoE 拨号状态
    pub async fn get_pppoe_status(&self, device_ip: &str) -> Result<PppoeStatusResponse> {
        // 部分固件 (xymm) 的该接口需要 site_cookie 鉴权,否则只返回错误信封
        // `{"code":10016,"message":"登录过期，请重新登录"}`; 其它固件 (xykj) 无需鉴权。
        // 这里尽力附带 cookie, 取不到时也照常发裸请求 —— 由下面的错误信封检查兜底,
        // 避免把鉴权失败静默当成"0 线路 / 0 速度"入库。
        let url = format!("http://{}:8080/v1.0/devices/multpppoe/status", device_ip);
        let mut req = self.client.get(&url);
        match self.site_cookie(device_ip).await {
            Ok(cookie) => req = req.header("Cookie", format!("site_cookie={}", cookie)),
            Err(e) => {
                tracing::warn!(device_ip, error = %e, "获取 site_cookie 失败, 改用无鉴权请求")
            }
        }
        let resp: PppoeStatusResponse = self.send_json(device_ip, req).await?;

        // 错误信封缺少所有正常字段, 会被 #[serde(default)] 解析成 totalline=0 /
        // multidial=[] 的"空成功响应"; 必须显式拦截, 让调用方走"设备不可达"告警。
        ensure_success_code(device_ip, "multpppoe/status", resp.code, &resp.message)?;

        Ok(resp)
    }

    /// 获取设备登录信息 (SN)
    pub async fn get_login_info(&self, device_ip: &str) -> Result<LoginInfoResponse> {
        let url = format!("http://{}:8080/v1.0/login_info", device_ip);
        let resp: LoginInfoResponse = self.send_json(device_ip, self.client.get(&url)).await?;
        ensure_success_code(device_ip, "login_info", Some(resp.code), &resp.message)?;
        Ok(resp)
    }

    /// 获取设备 site_cookie JWT: 通过 login_info 取 SN, 再生成 HS256 JWT。
    async fn site_cookie(&self, device_ip: &str) -> Result<String> {
        let login_info = self.get_login_info(device_ip).await?;
        let sn = login_info.result.map(|r| r.sn).unwrap_or_default();
        if sn.is_empty() {
            return Err(OtMonError::Config(format!(
                "设备 {} login_info 返回空 SN",
                device_ip
            )));
        }
        generate_site_cookie(&sn)
    }

    /// 获取设备硬件状态 (需要 site_cookie JWT)
    pub async fn get_hardware_status(&self, device_ip: &str) -> Result<HardwareStatusResponse> {
        let cookie = self.site_cookie(device_ip).await?;
        let url = format!("http://{}:8080/v1.0/devices/status", device_ip);
        let resp: HardwareStatusResponse = self
            .send_json(
                device_ip,
                self.client
                    .get(&url)
                    .header("Cookie", format!("site_cookie={}", cookie)),
            )
            .await?;
        ensure_success_code(device_ip, "devices/status", resp.code, &resp.message)?;
        Ok(resp)
    }

    /// 上传加密的网络配置到设备
    pub async fn set_network_config(
        &self,
        device_ip: &str,
        encrypted: &EncryptedRequest,
    ) -> Result<()> {
        let url = format!(
            "http://{}:8080/v1.0/devices/multpppoe/set_dhcp_conf",
            device_ip
        );

        let resp: SetConfResponse = self
            .send_json(device_ip, self.client.post(&url).json(encrypted))
            .await?;
        ensure_success_code(
            device_ip,
            "multpppoe/set_dhcp_conf",
            Some(resp.code),
            &resp.message,
        )?;

        tracing::info!(device_ip, "网络配置上传成功");
        Ok(())
    }
}

fn device_api_error(device_ip: &str, source: reqwest::Error) -> OtMonError {
    OtMonError::DeviceApi {
        device_ip: device_ip.to_string(),
        source,
    }
}

fn ensure_success_code(
    device_ip: &str,
    endpoint: &str,
    code: Option<i32>,
    message: &str,
) -> Result<()> {
    let Some(code) = code.filter(|code| *code != 0) else {
        return Ok(());
    };

    Err(OtMonError::DeviceProtocol {
        device_ip: device_ip.to_string(),
        endpoint: endpoint.to_string(),
        message: format!("code={code}, msg={message}"),
    })
}

/// 生成 site_cookie JWT (HS256, key="guyf131gIS2g1")
fn generate_site_cookie(sn: &str) -> Result<String> {
    use jsonwebtoken::{EncodingKey, Header, encode};

    const JWT_KEY: &[u8] = b"guyf131gIS2g1";

    // esn = MD5(SN)[:8]
    let mut hasher = Md5::new();
    hasher.update(sn.as_bytes());
    let md5_hex = format!("{:x}", hasher.finalize());
    let esn = &md5_hex[..8];

    #[derive(Serialize)]
    struct Claims {
        esn: String,
        exp: i64,
        iss: String,
    }

    let claims = Claims {
        esn: esn.to_string(),
        exp: chrono::Utc::now().timestamp() + 259200, // +3 days
        iss: "activation".to_string(),
    };

    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(JWT_KEY),
    )
    .map_err(|e| OtMonError::Config(format!("JWT 生成失败: {e}")))
}

#[cfg(test)]
mod tests {
    use super::{DeviceClient, SetConfResponse, ensure_success_code};
    use crate::error::OtMonError;
    use reqwest::StatusCode;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_response(status: &str, body: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let status = status.to_string();
        let body = body.to_string();

        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0_u8; 1024];
            let _ = stream.read(&mut request).await.unwrap();
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).await.unwrap();
        });

        format!("http://{address}")
    }

    #[tokio::test]
    async fn rejects_non_success_http_status_before_accepting_json() {
        let url = spawn_response("500 Internal Server Error", "{}").await;
        let client = DeviceClient::new();
        let error = client
            .send_json::<serde_json::Value>("192.0.2.1", client.client.get(url))
            .await
            .unwrap_err();

        match error {
            OtMonError::DeviceApi { source, .. } => {
                assert_eq!(source.status(), Some(StatusCode::INTERNAL_SERVER_ERROR));
            }
            other => panic!("expected DeviceApi error, got {other}"),
        }
    }

    #[test]
    fn rejects_device_error_envelopes() {
        let error = ensure_success_code("192.0.2.1", "devices/status", Some(10016), "登录过期")
            .unwrap_err();

        assert!(matches!(error, OtMonError::DeviceProtocol { .. }));
        assert!(error.to_string().contains("10016"));
    }

    #[test]
    fn set_config_response_requires_an_explicit_code() {
        assert!(serde_json::from_str::<SetConfResponse>("{}").is_err());
        let response: SetConfResponse =
            serde_json::from_str(r#"{"code":0,"message":"ok"}"#).unwrap();
        assert_eq!(response.code, 0);
    }
}
