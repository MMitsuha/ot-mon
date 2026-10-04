use crate::api::types::{
    EncryptedRequest, HardwareStatusResponse, LoginInfoResponse, PppoeStatusResponse,
};
use crate::error::{OtMonError, Result};
use md5::{Digest, Md5};
use reqwest::header::COOKIE;
use reqwest::{Client, RequestBuilder};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// Every supported firmware serves its management API on this port.
const DEVICE_API_PORT: u16 = 8080;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const SITE_COOKIE_KEY: &[u8] = b"guyf131gIS2g1";
const SITE_COOKIE_TTL_SECS: i64 = 3 * 24 * 60 * 60;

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
    port: u16,
}

impl DeviceClient {
    pub fn new() -> Self {
        Self::with_port(DEVICE_API_PORT)
    }

    pub(crate) fn with_port(port: u16) -> Self {
        Self {
            client: Client::builder()
                .timeout(REQUEST_TIMEOUT)
                .build()
                .expect("创建 HTTP 客户端失败"),
            port,
        }
    }

    fn url(&self, device_ip: &str, path: &str) -> String {
        format!("http://{device_ip}:{}/v1.0/{path}", self.port)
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
        let mut request = self
            .client
            .get(self.url(device_ip, "devices/multpppoe/status"));
        match self.site_cookie(device_ip).await {
            Ok(cookie) => request = with_site_cookie(request, &cookie),
            Err(error) => {
                tracing::warn!(%device_ip, %error, "⚠️ 获取 site_cookie 失败，改用无鉴权请求")
            }
        }
        let response: PppoeStatusResponse = self.send_json(device_ip, request).await?;

        // 错误信封缺少所有正常字段, 会被 #[serde(default)] 解析成 totalline=0 /
        // multidial=[] 的"空成功响应"; 必须显式拦截, 让调用方走"设备不可达"告警。
        ensure_success_code(
            device_ip,
            "multpppoe/status",
            response.code,
            &response.message,
        )?;
        Ok(response)
    }

    /// 获取设备硬件状态 (需要 site_cookie JWT)
    pub async fn get_hardware_status(&self, device_ip: &str) -> Result<HardwareStatusResponse> {
        let cookie = self.site_cookie(device_ip).await?;
        let request = with_site_cookie(
            self.client.get(self.url(device_ip, "devices/status")),
            &cookie,
        );
        let response: HardwareStatusResponse = self.send_json(device_ip, request).await?;
        ensure_success_code(
            device_ip,
            "devices/status",
            response.code,
            &response.message,
        )?;
        Ok(response)
    }

    /// 上传加密的网络配置到设备
    pub async fn set_network_config(
        &self,
        device_ip: &str,
        encrypted: &EncryptedRequest,
    ) -> Result<()> {
        let request = self
            .client
            .post(self.url(device_ip, "devices/multpppoe/set_dhcp_conf"))
            .json(encrypted);
        let response: SetConfResponse = self.send_json(device_ip, request).await?;
        ensure_success_code(
            device_ip,
            "multpppoe/set_dhcp_conf",
            Some(response.code),
            &response.message,
        )
    }

    /// 获取设备 site_cookie JWT: 通过 login_info 取 SN, 再生成 HS256 JWT。
    async fn site_cookie(&self, device_ip: &str) -> Result<String> {
        let login_info: LoginInfoResponse = self
            .send_json(
                device_ip,
                self.client.get(self.url(device_ip, "login_info")),
            )
            .await?;
        ensure_success_code(
            device_ip,
            "login_info",
            Some(login_info.code),
            &login_info.message,
        )?;

        let sn = login_info
            .result
            .map(|result| result.sn)
            .unwrap_or_default();
        if sn.is_empty() {
            return Err(OtMonError::DeviceProtocol {
                device_ip: device_ip.to_string(),
                endpoint: "login_info".to_string(),
                message: "返回空 SN".to_string(),
            });
        }
        generate_site_cookie(&sn)
    }
}

fn with_site_cookie(request: RequestBuilder, cookie: &str) -> RequestBuilder {
    request.header(COOKIE, format!("site_cookie={cookie}"))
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

    Err(OtMonError::DeviceRejected {
        device_ip: device_ip.to_string(),
        endpoint: endpoint.to_string(),
        code,
        message: message.to_string(),
    })
}

/// 生成 site_cookie JWT (HS256): `{esn: MD5(SN)[:8], exp: now + 3 天, iss: "activation"}`
fn generate_site_cookie(sn: &str) -> Result<String> {
    use jsonwebtoken::{EncodingKey, Header, encode};

    #[derive(Serialize)]
    struct Claims<'a> {
        esn: &'a str,
        exp: i64,
        iss: &'static str,
    }

    let md5_hex = format!("{:x}", Md5::digest(sn.as_bytes()));
    let claims = Claims {
        esn: &md5_hex[..8],
        exp: chrono::Utc::now().timestamp() + SITE_COOKIE_TTL_SECS,
        iss: "activation",
    };

    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(SITE_COOKIE_KEY),
    )
    .map_err(|e| OtMonError::Crypto(format!("JWT 生成失败: {e}")))
}

#[cfg(test)]
mod tests {
    use super::{DeviceClient, SetConfResponse, ensure_success_code};
    use crate::error::OtMonError;
    use crate::test_support::TestServer;
    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use reqwest::StatusCode;

    const LOGIN_INFO: &str = "/v1.0/login_info";
    const PPPOE_STATUS: &str = "/v1.0/devices/multpppoe/status";

    fn ok(body: &str) -> (&'static str, String) {
        ("200 OK", body.to_string())
    }

    #[tokio::test]
    async fn rejects_non_success_http_status_before_accepting_json() {
        let server = TestServer::start(|_| ("500 Internal Server Error", "{}".to_string())).await;
        let client = DeviceClient::new();
        let error = client
            .send_json::<serde_json::Value>("192.0.2.1", client.client.get(&server.url))
            .await
            .unwrap_err();

        match error {
            OtMonError::DeviceApi { source, .. } => {
                assert_eq!(source.status(), Some(StatusCode::INTERNAL_SERVER_ERROR));
            }
            other => panic!("expected DeviceApi error, got {other}"),
        }
    }

    #[tokio::test]
    async fn authenticates_status_requests_with_a_site_cookie() {
        let server = TestServer::start(|request| match request.path.as_str() {
            LOGIN_INFO => ok(r#"{"code":0,"result":{"sn":"SN-0001"}}"#),
            PPPOE_STATUS => ok(r#"{"totalline":1,"connectedline":1,"multidial":[{"tag":"wan1"}]}"#),
            _ => ("404 Not Found", "{}".to_string()),
        })
        .await;
        let client = DeviceClient::with_port(server.port);

        let status = client.get_pppoe_status("127.0.0.1").await.unwrap();
        assert_eq!(status.totalline, 1);
        assert_eq!(status.multidial[0].tag, "wan1");

        let request = server.requests_to(PPPOE_STATUS).remove(0);
        let cookie = request.header("cookie").unwrap();
        let token = cookie.strip_prefix("site_cookie=").unwrap();
        let claims = token.split('.').nth(1).unwrap();
        let claims: serde_json::Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(claims).unwrap()).unwrap();
        // esn = MD5("SN-0001")[:8]
        assert_eq!(claims["esn"], "919b19f4");
        assert_eq!(claims["iss"], "activation");
    }

    #[tokio::test]
    async fn falls_back_to_an_unauthenticated_status_request() {
        let server = TestServer::start(|request| match request.path.as_str() {
            LOGIN_INFO => ok(r#"{"code":0,"result":{"sn":""}}"#),
            _ => ok(r#"{"totalline":0,"multidial":[]}"#),
        })
        .await;
        let client = DeviceClient::with_port(server.port);

        client.get_pppoe_status("127.0.0.1").await.unwrap();
        let request = server.requests_to(PPPOE_STATUS).remove(0);
        assert_eq!(request.header("cookie"), None);
    }

    #[tokio::test]
    async fn rejects_status_error_envelopes_instead_of_reporting_zero_lines() {
        let server = TestServer::start(|request| match request.path.as_str() {
            LOGIN_INFO => ("500 Internal Server Error", "{}".to_string()),
            _ => ok(r#"{"code":10016,"message":"登录过期，请重新登录"}"#),
        })
        .await;
        let client = DeviceClient::with_port(server.port);

        let error = client.get_pppoe_status("127.0.0.1").await.unwrap_err();
        assert!(matches!(
            error,
            OtMonError::DeviceRejected { code: 10016, .. }
        ));
        assert!(error.to_string().contains("multpppoe/status"));
        assert!(error.to_string().contains("10016"));
    }

    #[test]
    fn rejects_device_error_envelopes() {
        let error = ensure_success_code("192.0.2.1", "devices/status", Some(10016), "登录过期")
            .unwrap_err();

        assert!(matches!(error, OtMonError::DeviceRejected { .. }));
        assert!(error.to_string().contains("code=10016, msg=登录过期"));
    }

    #[test]
    fn set_config_response_requires_an_explicit_code() {
        assert!(serde_json::from_str::<SetConfResponse>("{}").is_err());
        let response: SetConfResponse =
            serde_json::from_str(r#"{"code":0,"message":"ok"}"#).unwrap();
        assert_eq!(response.code, 0);
    }
}
