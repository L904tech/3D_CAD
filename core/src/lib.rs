//! 3D_CAD core: the SolidCraft engine (sketches, features, parameters, timeline) with no user
//! interface, for a WebXR front end. Everything goes through engine commands, so a design made
//! here opens in SolidCraft with its timeline and parameters intact.

use serde_json::{Value, json};
use solidcraft_engine::Session;

const STL_PATH: &str = "/tmp/cadxr-model.stl";
const MAX_STL: usize = 256 * 1024 * 1024;

/// The engine's one-time start-up, as SolidCraft's own web app does it before any command.
fn start() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        #[cfg(target_arch = "wasm32")]
        web::install_panic_hook();
        // The registry wants every command family handed over; CAM (CNC machining) is left
        // empty here, as 3D_CAD makes parts for 3D printing.
        static NO_CAM: [solidcraft_engine::CommandSpec; 0] = [];
        solidcraft_engine::cmd::install(&[("cam", &NO_CAM)]);
        solidcraft_engine::kernel::start();
        solidcraft_engine::kernel::rigor::follow_designs();
    });
}

pub struct Core {
    session: Session,
}

impl Default for Core {
    fn default() -> Self {
        Self::new()
    }
}

impl Core {
    pub fn new() -> Self {
        start();
        Self { session: Session::default() }
    }

    /// Run one engine command; `params` is a JSON object.
    pub fn execute(&mut self, command: &str, params: &Value) -> Result<Value, String> {
        self.session.execute(command, params).map_err(|e| e.to_string())
    }

    /// Run `{"commands": [{command, params}, ...]}` (the format of SolidCraft's examples/*.json).
    pub fn run_script(&mut self, script: &Value) -> Result<Vec<Value>, String> {
        let steps = script.get("commands").and_then(Value::as_array).ok_or("expected {\"commands\": [...]}")?;
        let mut out = Vec::with_capacity(steps.len());
        for (i, step) in steps.iter().enumerate() {
            let id = step.get("command").and_then(Value::as_str).ok_or(format!("step {i}: no command"))?;
            let params = step.get("params").cloned().unwrap_or_else(|| json!({}));
            out.push(self.execute(id, &params).map_err(|e| format!("step {i} ({id}): {e}"))?);
        }
        Ok(out)
    }

    /// The whole model as binary STL bytes (millimetres), through SolidCraft's own exporter.
    pub fn stl(&mut self) -> Result<Vec<u8>, String> {
        self.execute("file.save_mesh", &json!({"path": STL_PATH}))?;
        let bytes = solidcraft_engine::io::vfs::read(STL_PATH, MAX_STL).map_err(|e| e.to_string())?;
        let _ = solidcraft_engine::io::vfs::remove(STL_PATH);
        Ok(bytes)
    }

    /// The design as a SolidCraft design file's JSON (what `.json` design files hold).
    pub fn design_json(&self) -> Result<String, String> {
        let bytes = solidcraft_engine::io::write_design(&self.session.design()).map_err(|e| e.to_string())?;
        String::from_utf8(bytes).map_err(|e| e.to_string())
    }

    /// Replace the design with one read from a SolidCraft design file's JSON.
    pub fn load_design_json(&mut self, text: &str) -> Result<(), String> {
        let doc = solidcraft_engine::io::read_design(text.as_bytes()).map_err(|e| e.to_string())?;
        self.session = Session::new(doc);
        Ok(())
    }

    /// Parameters, bodies and timeline, with measurements (volume etc.).
    pub fn inspect(&mut self) -> Result<Value, String> {
        self.execute("document.inspect", &json!({"measure": true}))
            .or_else(|_| self.execute("doc.inspect", &json!({"measure": true})))
    }
}

#[cfg(target_arch = "wasm32")]
mod web {
    use super::*;
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    extern "C" {
        #[wasm_bindgen(js_namespace = console, js_name = error)]
        fn console_error(s: &str);
    }

    /// Panics show their message in the browser console instead of a bare "unreachable".
    pub(crate) fn install_panic_hook() {
        std::panic::set_hook(Box::new(|info| console_error(&format!("cadxr-core panic: {info}"))));
    }

    fn err(e: String) -> JsValue {
        JsValue::from_str(&e)
    }

    fn parse(s: &str) -> Result<Value, JsValue> {
        if s.trim().is_empty() { Ok(json!({})) } else { serde_json::from_str(s).map_err(|e| err(e.to_string())) }
    }

    #[wasm_bindgen]
    pub struct CadCore {
        inner: Core,
    }

    #[wasm_bindgen]
    impl CadCore {
        #[wasm_bindgen(constructor)]
        pub fn new() -> CadCore {
            CadCore { inner: Core::new() }
        }

        /// execute("solid.box", '{"length":30,"width":20,"height":10}') -> JSON string
        pub fn execute(&mut self, command: &str, params_json: &str) -> Result<String, JsValue> {
            let p = parse(params_json)?;
            self.inner.execute(command, &p).map(|v| v.to_string()).map_err(err)
        }

        pub fn run_script(&mut self, script_json: &str) -> Result<String, JsValue> {
            let s = parse(script_json)?;
            self.inner.run_script(&s).map(|v| Value::Array(v).to_string()).map_err(err)
        }

        pub fn stl(&mut self) -> Result<Vec<u8>, JsValue> {
            self.inner.stl().map_err(err)
        }

        pub fn design_json(&self) -> Result<String, JsValue> {
            self.inner.design_json().map_err(err)
        }

        pub fn load_design_json(&mut self, text: &str) -> Result<(), JsValue> {
            self.inner.load_design_json(text).map_err(err)
        }

        pub fn inspect(&mut self) -> Result<String, JsValue> {
            self.inner.inspect().map(|v| v.to_string()).map_err(err)
        }
    }

    impl Default for CadCore {
        fn default() -> Self {
            Self::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bracket_example_builds_and_exports() {
        let mut core = Core::new();
        let script: Value = serde_json::from_str(include_str!("../../../examples/bracket.json")).unwrap();
        core.run_script(&script).unwrap();
        let stl = core.stl().unwrap();
        assert!(stl.len() > 84, "stl too small: {}", stl.len());
        let text = core.design_json().unwrap();
        let mut again = Core::new();
        again.load_design_json(&text).unwrap();
        assert!(again.stl().unwrap().len() > 84);
        // change a parameter and rebuild
        core.execute("parameters.change", &json!({"name": "width", "expression": "80 mm"})).unwrap();
        assert!(core.stl().unwrap().len() > 84);
    }
}
