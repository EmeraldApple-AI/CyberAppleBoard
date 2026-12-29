//! CyberApple Board library: local-first whiteboard engine.
//! Modules are split so integration tests and the packaged desktop binary share one core.

pub mod archive;
pub mod mcp;
pub mod model;
pub mod server;
pub mod store;
pub mod ui_assets;
pub mod workspace;
