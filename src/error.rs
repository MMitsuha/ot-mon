use crate::api::types::SrunApiError;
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
    #[error("Srun API请求失败: {0}")]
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

fn manual_retry_hint(error: &SrunApiError) -> &'static str {
    if error.requires_manual_intervention() {
        "; 上游要求检查网络状态后再手动重试"
    } else {
        ""
    }
}

pub type Result<T> = std::result::Result<T, OtMonError>;
