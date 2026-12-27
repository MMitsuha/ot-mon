use crate::api::types::SrunApiError;
use std::io::ErrorKind;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum OtMonError {
    #[error("设备API请求失败 ({device_ip}): {source}")]
    DeviceApi {
        device_ip: String,
        source: reqwest::Error,
    },

    /// The device answered with an error envelope (`code != 0`).
    #[error("设备API响应协议错误 ({device_ip}, {endpoint}): code={code}, msg={message}")]
    DeviceRejected {
        device_ip: String,
        endpoint: String,
        code: i32,
        message: String,
    },

    #[error("设备API响应协议错误 ({device_ip}, {endpoint}): {message}")]
    DeviceProtocol {
        device_ip: String,
        endpoint: String,
        message: String,
    },

    // No `#[from]`: a stray `?` on a device request must not be reported as a
    // Srun failure.
    #[error("Srun API{reason}: {0}", reason = http_failure(.0))]
    SrunRequest(#[source] reqwest::Error),

    #[error("Srun API响应协议错误: {0}")]
    SrunProtocol(String),

    /// srun-auto-dial reported a structured error for an operation.
    #[error("Srun 操作失败 ({operation}): {error}{}", manual_retry_hint(.error))]
    SrunRejected {
        operation: String,
        error: SrunApiError,
    },

    #[error("Srun 操作失败 ({operation}): {message}")]
    SrunOperationFailed { operation: String, message: String },

    #[error("MongoDB 错误: {0}")]
    Mongo(#[from] mongodb::error::Error),

    #[error("加密失败: {0}")]
    Crypto(String),

    #[error("JSON 解析失败: {0}")]
    Json(#[from] serde_json::Error),
}

/// Keep logs, persisted relogin events and Telegram consistent without
/// including a request URL or arbitrary error text in the notification.
pub(crate) fn http_failure(error: &reqwest::Error) -> String {
    if error.is_connect() {
        return match io_failure_cause(error) {
            _ if error.is_timeout() => "连接失败 (连接超时)".to_string(),
            Some(cause) => format!("连接失败 ({cause})"),
            None if error.url().is_some_and(|url| url.scheme() == "https") => {
                "HTTPS 连接失败，请检查服务地址和证书".to_string()
            }
            None => "连接失败".to_string(),
        };
    }
    if error.is_timeout() {
        return "请求超时".to_string();
    }
    if let Some(status) = error.status() {
        return format!("返回 HTTP {}", status.as_u16());
    }
    // A reset can arrive after the TCP connection was established.
    if let Some(cause) = io_failure_cause(error) {
        return format!("请求失败 ({cause})");
    }
    if error.is_decode() {
        return "响应格式无法解析".to_string();
    }
    if error.is_request() {
        return "未收到 HTTP 响应，请检查服务协议和端口".to_string();
    }
    "请求失败".to_string()
}

fn io_failure_cause(error: &reqwest::Error) -> Option<&'static str> {
    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error);
    while let Some(current) = source {
        if let Some(io_error) = current.downcast_ref::<std::io::Error>() {
            match io_error.kind() {
                ErrorKind::ConnectionRefused => return Some("连接被拒绝"),
                ErrorKind::TimedOut => return Some("连接超时"),
                ErrorKind::HostUnreachable => return Some("主机不可达"),
                ErrorKind::NetworkUnreachable => return Some("网络不可达"),
                ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted => {
                    return Some("连接被重置");
                }
                ErrorKind::BrokenPipe | ErrorKind::UnexpectedEof => return Some("连接提前关闭"),
                _ => {}
            }
        }
        source = current.source();
    }
    None
}

fn manual_retry_hint(error: &SrunApiError) -> &'static str {
    if error.requires_manual_intervention() {
        "; 上游要求检查网络状态后再手动重试"
    } else {
        ""
    }
}

pub type Result<T> = std::result::Result<T, OtMonError>;
