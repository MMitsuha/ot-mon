use crate::config::MongoConfig;
use crate::db::models::{HardwareStatusDoc, PppoeStatusDoc, ReloginEventDoc};
use crate::error::Result;
use mongodb::bson::doc;
use mongodb::options::IndexOptions;
use mongodb::{Client, Collection, Database, IndexModel};
use std::time::Duration;

// The web dashboard reads these collections by name.
const PPPOE_STATUS: &str = "pppoe_status";
const HARDWARE_STATUS: &str = "hardware_status";
const RELOGIN_EVENTS: &str = "relogin_events";

/// Status samples expire after 30 days; relogin events are kept.
const STATUS_RETENTION: Duration = Duration::from_secs(30 * 24 * 60 * 60);

pub struct MongoStore {
    db: Database,
}

impl MongoStore {
    pub async fn connect(config: &MongoConfig) -> Result<Self> {
        let client = Client::with_uri_str(&config.uri).await?;
        let db = client.database(&config.database);
        tracing::info!(database = %config.database, "✅ MongoDB 连接成功");
        Ok(Self { db })
    }

    fn status_collection(&self) -> Collection<PppoeStatusDoc> {
        self.db.collection(PPPOE_STATUS)
    }

    fn relogin_collection(&self) -> Collection<ReloginEventDoc> {
        self.db.collection(RELOGIN_EVENTS)
    }

    fn hw_status_collection(&self) -> Collection<HardwareStatusDoc> {
        self.db.collection(HARDWARE_STATUS)
    }

    pub async fn ensure_indexes(&self) -> Result<()> {
        self.status_collection()
            .create_indexes([device_timeline_index(), status_expiry_index()])
            .await?;
        self.hw_status_collection()
            .create_indexes([device_timeline_index(), status_expiry_index()])
            .await?;
        self.relogin_collection()
            .create_index(device_timeline_index())
            .await?;

        tracing::info!("✅ MongoDB 索引创建完成");
        Ok(())
    }

    pub async fn insert_status(&self, doc: PppoeStatusDoc) -> Result<()> {
        self.status_collection().insert_one(doc).await?;
        Ok(())
    }

    pub async fn insert_relogin_event(&self, doc: ReloginEventDoc) -> Result<()> {
        self.relogin_collection().insert_one(doc).await?;
        Ok(())
    }

    pub async fn insert_hw_status(&self, doc: HardwareStatusDoc) -> Result<()> {
        self.hw_status_collection().insert_one(doc).await?;
        Ok(())
    }
}

/// 按设备+时间倒序, 服务 "某设备最近 N 条" 一类查询。
fn device_timeline_index() -> IndexModel {
    IndexModel::builder()
        .keys(doc! { "device_ip": 1, "timestamp": -1 })
        .build()
}

fn status_expiry_index() -> IndexModel {
    IndexModel::builder()
        .keys(doc! { "timestamp": 1 })
        .options(
            IndexOptions::builder()
                .expire_after(STATUS_RETENTION)
                .build(),
        )
        .build()
}
