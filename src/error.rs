use thiserror::Error;

#[derive(Error, Debug)]
pub enum OtMonError {
    #[error("设备API请求失败 ({device_ip}): {source}")]
    DeviceApi {
        device_ip: String,
        source: reqwest::Error,
    },

    #[error("设备API响应协议错误 ({device_ip}, {endpoint}): {message}")]
    DeviceProtocol {
        device_ip: String,
        endpoint: String,
        message: String,
    },

    #[error("Srun API请求失败: {0}")]
    SrunRequest(#[from] reqwest::Error),

    #[error("Srun API响应协议错误: {0}")]
    SrunProtocol(String),

    #[error("Srun 操作失败 ({operation}): {message}")]
    SrunOperationFailed { operation: String, message: String },

    #[error("MongoDB 错误: {0}")]
    Mongo(#[from] mongodb::error::Error),

    #[error("配置错误: {0}")]
    Config(String),

    #[error("JSON 解析失败: {0}")]
    Json(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, OtMonError>;
