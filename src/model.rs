use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const APP_NAME: &str = "CyberAppleBoard";
pub const SCHEMA_VERSION: u32 = 1;
pub const FILE_EXT: &str = "cboard";
pub const ITEM_KINDS: [&str; 6] = ["text", "sticky", "shape", "image", "link", "arrow"];
pub const PALETTE: [&str; 7] = ["cyan", "pink", "lime", "gold", "violet", "red", "steel"];
pub const SIDES: [&str; 4] = ["top", "right", "bottom", "left"];
pub const ROUTES: [&str; 3] = ["auto", "elbow", "straight"];
pub const PRIORITIES: [&str; 5] = ["critical", "high", "medium", "low", "none"];
pub const ISSUE_KINDS: [&str; 4] = ["task", "story", "bug", "epic"];
pub const MAX_TEXT: usize = 1_000_000;
pub const MAX_ITEMS: usize = 20_000;
pub const MAX_ISSUES: usize = 20_000;

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn new_id(prefix: &str) -> String {
    format!("{}_{}", prefix, Uuid::new_v4().simple())
}

fn default_zoom() -> f64 { 1.0 }
fn default_true() -> bool { true }
fn default_grid() -> f32 { 32.0 }
fn default_background() -> String { "dots".to_string() }
fn default_color() -> String { "cyan".to_string() }
fn default_style() -> String { "body".to_string() }
fn default_fit() -> String { "contain".to_string() }
fn default_shape() -> String { "rounded".to_string() }
fn default_route() -> String { "auto".to_string() }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Camera {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
}
impl Default for Camera {
    fn default() -> Self {
        Self { x: 0.0, y: 0.0, zoom: default_zoom() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct BoardSettings {
    pub snap: bool,
    pub grid: f32,
    pub background: String,
    pub show_minimap: bool,
    #[serde(default = "default_true")]
    pub show_image_labels: bool,
}
impl Default for BoardSettings {
    fn default() -> Self {
        Self {
            snap: default_true(),
            grid: default_grid(),
            background: default_background(),
            show_minimap: default_true(),
            show_image_labels: default_true(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct ViewState {
    pub camera: Camera,
    pub settings: BoardSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Item {
    pub id: String,
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub text: String,
    pub color: String,
    pub style: String,
    pub shape: String,
    pub asset: String,
    pub fit: String,
    // Image crop rectangle in native asset pixels: "x,y,w,h" (x,y = top-left
    // corner, w/h = size). Empty means the whole asset. Trimmed in-canvas with
    // the Shift+C crop handles or the inspector; render draws only this window
    // of the source image.
    pub crop: String,
    // Frame design for image items: '' or 'classic' (default, corner brackets),
    // 'none' (frameless), 'polaroid' (white border + bottom caption bar),
    // 'tape' (accent bar top/bottom), 'corner' (accent corner ticks).
    // Non-image items must leave this empty.
    pub frame: String,
    // Optional image caption (drawn below the frame; only meaningful with
    // frame = 'polaroid' or 'tape'). Empty means no caption.
    pub caption: String,
    // Image transform/effects (image items only; defaults are identity).
    // rotate: degrees clockwise 0..360. brightness/contrast/saturation are
    // percentages 0..200 (100 = identity). hue: degrees -180..180 (0 = id).
    // vignette: strength 0..100 (0 = off). vignette_radius: 0..100 inner
    // radius (50 default) — larger keeps more of the centre clear.
    pub rotate: f64,
    pub brightness: f64,
    pub contrast: f64,
    pub saturation: f64,
    pub hue: f64,
    pub vignette: f64,
    pub vignette_radius: f64,
    pub url: String,
    pub group: String,
    pub from: String,
    pub to: String,
    pub from_side: String,
    pub to_side: String,
    pub route: String,
    pub dashed: bool,
    pub tags: Vec<String>,
    pub x2: Option<f64>,
    pub y2: Option<f64>,
    pub locked: bool,
}
impl Default for Item {
    fn default() -> Self {
        Self {
            id: String::new(),
            kind: "text".to_string(),
            x: 0.0,
            y: 0.0,
            w: 180.0,
            h: 48.0,
            text: String::new(),
            color: default_color(),
            style: default_style(),
            shape: default_shape(),
            asset: String::new(),
            fit: default_fit(),
            crop: String::new(),
            frame: String::new(),
            caption: String::new(),
            rotate: 0.0,
            brightness: 100.0,
            contrast: 100.0,
            saturation: 100.0,
            hue: 0.0,
            vignette: 0.0,
            vignette_radius: 50.0,
            url: String::new(),
            group: String::new(),
            from: String::new(),
            to: String::new(),
            from_side: String::new(),
            to_side: String::new(),
            route: default_route(),
            dashed: false,
            tags: Vec::new(),
            x2: None,
            y2: None,
            locked: false,
        }
    }
}

impl Item {
    #[allow(clippy::too_many_arguments)]
    pub fn create(id: &str, kind: &str, x: f64, y: f64, w: f64, h: f64, text: &str, color: &str) -> Self {
        let mut it = Item {
            id: id.to_string(),
            kind: kind.to_string(),
            x,
            y,
            w,
            h,
            text: text.to_string(),
            color: color.to_string(),
            ..Default::default()
        };
        match kind {
            "title" => unreachable!("title is not an item kind"),
            "sticky" => {
                it.style = "body".into();
            }
            "shape" => {
                it.shape = "rounded".into();
            }
            "image" => {
                it.asset = String::new();
                it.fit = "cover".into();
                it.color = "steel".into();
            }
            "link" => {
                it.color = "violet".into();
            }
            "arrow" => {
                it.color = "lime".into();
                it.route = "auto".into();
            }
            _ => {}
        }
        it
    }

    pub fn is_arrow(&self) -> bool {
        self.kind == "arrow"
    }

    pub fn is_connected(&self) -> bool {
        self.kind == "arrow" && !self.from.is_empty() && !self.to.is_empty()
    }

    pub fn bounds(&self) -> (f64, f64, f64, f64) {
        (self.x, self.y, self.x + self.w, self.y + self.h)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AssetMeta {
    pub id: String,
    pub ext: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub name: String,
    pub added_ms: u64,
}
impl Default for AssetMeta {
    fn default() -> Self {
        Self {
            id: String::new(),
            ext: "png".into(),
            mime: "image/png".into(),
            width: 0,
            height: 0,
            bytes: 0,
            name: String::new(),
            added_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Column {
    pub id: String,
    pub name: String,
    pub color: String,
    pub wip_limit: u32,
}
impl Default for Column {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: "NEW COLUMN".into(),
            color: default_color(),
            wip_limit: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Issue {
    pub key: String,
    pub title: String,
    pub description: String,
    pub status: String,
    pub priority: String,
    pub kind: String,
    pub assignee: String,
    pub labels: Vec<String>,
    pub points: f64,
    pub item_ids: Vec<String>,
    pub order: f64,
    pub created_ms: u64,
    pub updated_ms: u64,
}
impl Default for Issue {
    fn default() -> Self {
        Self {
            key: String::new(),
            title: String::new(),
            description: String::new(),
            status: "todo".into(),
            priority: "medium".into(),
            kind: "task".into(),
            assignee: String::new(),
            labels: Vec::new(),
            points: 0.0,
            item_ids: Vec::new(),
            order: 0.0,
            created_ms: 0,
            updated_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Workflow {
    pub next_number: u32,
    pub columns: Vec<Column>,
    pub issues: Vec<Issue>,
}
impl Default for Workflow {
    fn default() -> Self {
        Self {
            next_number: 101,
            columns: vec![
                Column { id: "todo".into(), name: "TO DO".into(), color: "cyan".into(), wip_limit: 0 },
                Column { id: "doing".into(), name: "IN PROGRESS".into(), color: "gold".into(), wip_limit: 0 },
                Column { id: "review".into(), name: "IN REVIEW".into(), color: "violet".into(), wip_limit: 0 },
                Column { id: "done".into(), name: "DONE".into(), color: "lime".into(), wip_limit: 0 },
            ],
            issues: Vec::new(),
        }
    }
}
impl Workflow {
    pub fn column(&self, id: &str) -> Option<&Column> {
        self.columns.iter().find(|c| c.id == id)
    }
    pub fn issue(&self, key: &str) -> Option<&Issue> {
        self.issues.iter().find(|i| i.key == key)
    }
    pub fn column_exists(&self, id: &str) -> bool {
        self.columns.iter().any(|c| c.id == id)
    }
    pub fn next_order(&self, status: &str) -> f64 {
        self.issues
            .iter()
            .filter(|i| i.status == status)
            .map(|i| i.order)
            .fold(-1.0_f64, f64::max)
            + 1.0
    }
    pub fn max_issue_number(&self) -> u32 {
        self.issues
            .iter()
            .filter_map(|i| i.key.rsplit('-').next())
            .filter_map(|n| n.parse::<u32>().ok())
            .max()
            .unwrap_or(0)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct BoardState {
    pub app: String,
    pub schema: u32,
    pub id: String,
    pub title: String,
    pub created_ms: u64,
    pub updated_ms: u64,
    pub rev: u64,
    pub view: ViewState,
    pub items: Vec<Item>,
    pub workflow: Workflow,
    pub assets: Vec<AssetMeta>,
}
impl Default for BoardState {
    fn default() -> Self {
        Self {
            app: APP_NAME.into(),
            schema: SCHEMA_VERSION,
            id: String::new(),
            title: "Untitled Board".into(),
            created_ms: 0,
            updated_ms: 0,
            rev: 0,
            view: ViewState::default(),
            items: Vec::new(),
            workflow: Workflow::default(),
            assets: Vec::new(),
        }
    }
}

impl BoardState {
    pub fn new(title: &str) -> Self {
        let t = now_ms();
        Self {
            id: new_id("brd"),
            title: if title.trim().is_empty() { "Untitled Board".into() } else { title.trim().to_string() },
            created_ms: t,
            updated_ms: t,
            ..Default::default()
        }
    }

    pub fn item(&self, id: &str) -> Option<&Item> {
        self.items.iter().find(|i| i.id == id)
    }

    /// First-run seeded workspace: compact operator notes, a tiny flow, and one onboarding task.
    pub fn seed_welcome(title: &str) -> Self {
        let mut b = Self::new(title);
        let mut title_item = Item::create("it_welcome_title", "text", 92.0, 70.0, 620.0, 64.0, "CYBERAPPLE // BOARD", "cyan");
        title_item.style = "title".into();
        title_item.color = "cyan".into();
        b.items.push(title_item);

        let mut sub = Item::create("it_welcome_sub", "text", 96.0, 140.0, 640.0, 26.0, "LOCAL-FIRST WORKSPACE  ·  ZERO CLOUD  ·  FULL TELEMETRY", "cyan");
        sub.style = "mono".into();
        sub.color = "cyan".into();
        b.items.push(sub);

        let mut note_a = Item::create(
            "it_welcome_note_a",
            "sticky",
            94.0,
            214.0,
            276.0,
            176.0,
            "PASTE OR DROP SCREENSHOTS\n\nCtrl+V an image straight from the clipboard. Multiselect images, then press COLLAGE to magnet them into a grid.",
            "gold",
        );
        note_a.styles_sticker_label();
        b.items.push(note_a);

        let mut note_b = Item::create(
            "it_welcome_note_b",
            "sticky",
            404.0,
            214.0,
            276.0,
            176.0,
            "CONNECT HERMES\n\nThe local MCP endpoint is live while this board is open. See the MCP panel in the inspector.\n\nhttp://127.0.0.1:47821/mcp",
            "pink",
        );
        note_b.styles_sticker_label();
        b.items.push(note_b);

        let n1 = Item::create("it_welcome_flow_1", "shape", 96.0, 468.0, 196.0, 84.0, "CAPTURE", "cyan");
        let n2 = Item::create("it_welcome_flow_2", "shape", 352.0, 468.0, 196.0, 84.0, "ARRANGE", "violet");
        let n3 = Item::create("it_welcome_flow_3", "shape", 608.0, 468.0, 196.0, 84.0, "SHIP IT", "lime");
        b.items.push(n1);
        b.items.push(n2);
        b.items.push(n3);

        let mut a1 = Item::create("it_welcome_arr_1", "arrow", 0.0, 0.0, 0.0, 0.0, "", "cyan");
        a1.from = "it_welcome_flow_1".into();
        a1.to = "it_welcome_flow_2".into();
        a1.from_side = "right".into();
        a1.to_side = "left".into();
        a1.route = "elbow".into();
        let mut a2 = Item::create("it_welcome_arr_2", "arrow", 0.0, 0.0, 0.0, 0.0, "", "cyan");
        a2.from = "it_welcome_flow_2".into();
        a2.to = "it_welcome_flow_3".into();
        a2.from_side = "right".into();
        a2.to_side = "left".into();
        a2.route = "elbow".into();
        b.items.push(a1);
        b.items.push(a2);

        let mut link = Item::create("it_welcome_link", "link", 94.0, 604.0, 302.0, 102.0, "MCP // HERMES INTERFACE", "violet");
        link.url = "http://127.0.0.1:47821/mcp".into();
        b.items.push(link);

        let mut brief = Item::create("it_welcome_brief", "text", 440.0, 604.0, 380.0, 80.0, "One board. Infinite space. Images travel inside the .cboard file itself.", "steel");
        brief.style = "body".into();
        brief.color = "steel".into();
        b.items.push(brief);

        b.workflow.next_number = 101;
        b.workflow.issues.push(Issue {
            key: "CAB-101".into(),
            title: "Connect Hermes to the local MCP endpoint".into(),
            description: "Open the MCP panel (status bar → MCP ONLINE). Register http://127.0.0.1:47821/mcp as an HTTP MCP server, then call board_get_state to inspect this board.".into(),
            status: "todo".into(),
            priority: "high".into(),
            kind: "task".into(),
            labels: vec!["onboarding".into()],
            order: 0.0,
            created_ms: now_ms(),
            updated_ms: now_ms(),
            item_ids: vec!["it_welcome_link".into()],
            ..Default::default()
        });
        b.workflow.issues.push(Issue {
            key: "CAB-102".into(),
            title: "Drop a screenshot and make a collage".into(),
            description: "Paste an image into the board, duplicate it with Ctrl+D, multiselect both and press COLLAGE in the selection bar.".into(),
            status: "done".into(),
            priority: "medium".into(),
            kind: "story".into(),
            labels: vec!["onboarding".into()],
            points: 1.0,
            order: 0.0,
            created_ms: now_ms(),
            updated_ms: now_ms(),
            item_ids: vec!["it_welcome_note_a".into()],
            ..Default::default()
        });
        b.rev = 0;
        b.updated_ms = now_ms();
        b
    }
}

impl Item {
    fn styles_sticker_label(&mut self) {
        self.style = "body".into();
        self.shape = "sticker".into();
    }
}

pub fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn clean_single_line(s: &str, max: usize) -> String {
    let t: String = s.chars().filter(|c| !c.is_control()).collect();
    t.trim().chars().take(max).collect()
}

pub fn has_prefix_keyword(u: &str) -> bool {
    // Links are opened through the OS shell, so reject control/whitespace characters and
    // scheme-only strings; this applies to every non-empty url field, not just kind=link.
    if u.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    let l = u.to_ascii_lowercase();
    ["http://", "https://", "mailto:"]
        .iter()
        .any(|prefix| l.starts_with(prefix) && l.len() > prefix.len())
}
