//! The person's dictation settings, kept in the local store (decision
//! 0007: per instance and account, wiped on sign-out) under
//! [`SETTINGS_KEY`]; the speed check's result under [`BENCHMARK_KEY`].
//! The web view reads and writes them only through the dictation commands.

use serde::{Deserialize, Serialize};

use super::binding::{Binding, TriggerMode};
use super::engine::Benchmark;
use super::overlay::OverlayPosition;
use super::pipeline::EngineMode;
use super::DictationCode;
use crate::error::AppResult;
use crate::store::AppStore;

/// Store key of [`DictationSettings`].
pub const SETTINGS_KEY: &str = "dictation.settings";
/// Store key of the speed check's [`Benchmark`].
pub const BENCHMARK_KEY: &str = "dictation.benchmark";

/// The recognition language. Parakeet detects German and English itself;
/// the platform's `transcription-v1` detects it too (its run takes no
/// language), so the choice is kept for a later engine.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Language {
    #[default]
    Auto,
    De,
    En,
}

/// Everything the settings section edits.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DictationSettings {
    /// Off until the person turns it on.
    pub enabled: bool,
    pub binding: Binding,
    pub trigger_mode: TriggerMode,
    /// A microphone id from `dictation_microphones`; `None`: the default one.
    pub microphone: Option<String>,
    pub language: Language,
    pub engine: EngineMode,
    /// A catalog model id; `None`: the recommended one.
    pub model_id: Option<String>,
    /// Tidy the text with the platform (off by default; only text leaves the PC).
    pub cleanup: bool,
    /// An optional second button „Diktieren + glätten“: dictates and always
    /// tidies (watched only while the platform offers the cleanup).
    pub cleanup_binding: Option<Binding>,
    /// Where the „Hört zu …“ pill sits on the screen.
    pub overlay_position: OverlayPosition,
}

impl DictationSettings {
    /// Checks what came from the web view.
    pub fn validated(mut self) -> Result<Self, DictationCode> {
        self.binding = self.binding.validated()?;
        self.cleanup_binding = self.cleanup_binding.map(Binding::validated).transpose()?;
        if self.cleanup_binding.as_ref() == Some(&self.binding) {
            // One button cannot mean two things.
            return Err(DictationCode::BindingInvalid);
        }
        self.microphone = self.microphone.filter(|id| !id.is_empty() && id.len() <= 512);
        self.model_id = self.model_id.filter(|id| !id.is_empty() && id.len() <= 128);
        Ok(self)
    }

    /// Whether a change from these settings is what asks for `binding`: it
    /// was not one of the buttons, or dictation was off.
    pub fn asks_anew_for(&self, binding: &Binding) -> bool {
        !self.enabled
            || (self.binding != *binding && self.cleanup_binding.as_ref() != Some(binding))
    }
}

/// Where settings are kept; the local store in the app, memory in tests.
pub trait SettingsStore: Send + Sync {
    fn load(&self) -> DictationSettings;
    fn save(&self, settings: &DictationSettings) -> AppResult<()>;
    fn benchmark(&self) -> Option<Benchmark>;
    fn save_benchmark(&self, benchmark: Benchmark) -> AppResult<()>;
}

impl SettingsStore for AppStore {
    fn load(&self) -> DictationSettings {
        self.read(SETTINGS_KEY).unwrap_or_default()
    }

    fn save(&self, settings: &DictationSettings) -> AppResult<()> {
        self.set(SETTINGS_KEY, settings)
    }

    fn benchmark(&self) -> Option<Benchmark> {
        self.read(BENCHMARK_KEY)
    }

    fn save_benchmark(&self, benchmark: Benchmark) -> AppResult<()> {
        self.set(BENCHMARK_KEY, &benchmark)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictation::binding::{LoneKey, MouseSide};
    use crate::folders::tests::TempDir;
    use crate::store::tests::store_in;

    #[test]
    fn defaults_are_off_local_and_hold() {
        let settings = DictationSettings::default();
        assert!(!settings.enabled);
        assert_eq!(settings.binding, Binding::LoneKey(LoneKey::RightCtrl));
        assert_eq!(settings.trigger_mode, TriggerMode::Hold);
        assert_eq!(settings.engine, EngineMode::Local);
        assert!(!settings.cleanup);
    }

    #[test]
    fn settings_round_trip_through_json_with_missing_fields() {
        let parsed: DictationSettings = serde_json::from_value(serde_json::json!({
            "enabled": true,
            "binding": {"kind": "mouse_button", "value": "x1"},
            "triggerMode": "toggle",
            "engine": "auto"
        }))
        .unwrap_or_default();
        assert!(parsed.enabled);
        assert_eq!(parsed.binding, Binding::MouseButton(MouseSide::X1));
        assert_eq!(parsed.trigger_mode, TriggerMode::Toggle);
        assert_eq!(parsed.engine, EngineMode::Auto);
        assert_eq!(parsed.language, Language::Auto);
        let json = serde_json::to_value(&parsed).unwrap_or_default();
        assert_eq!(json["modelId"], serde_json::Value::Null);
    }

    #[test]
    fn validation_normalizes_and_refuses() {
        let settings = DictationSettings {
            binding: Binding::Shortcut("alt+ctrl+d".into()),
            microphone: Some(String::new()),
            ..DictationSettings::default()
        };
        let checked = settings.validated();
        assert_eq!(
            checked.as_ref().map(|s| s.binding.clone()),
            Ok(Binding::Shortcut("Ctrl+Alt+D".into()))
        );
        assert_eq!(checked.map(|s| s.microphone), Ok(None));
        let bad = DictationSettings {
            binding: Binding::Shortcut("D".into()),
            ..DictationSettings::default()
        };
        assert_eq!(bad.validated(), Err(DictationCode::BindingInvalid));
    }

    #[test]
    fn the_second_button_is_checked_and_must_differ() {
        let settings = DictationSettings {
            cleanup_binding: Some(Binding::Shortcut("shift+ctrl+d".into())),
            ..DictationSettings::default()
        };
        assert_eq!(
            settings.validated().map(|s| s.cleanup_binding),
            Ok(Some(Binding::Shortcut("Ctrl+Shift+D".into())))
        );
        let same = DictationSettings {
            cleanup_binding: Some(Binding::LoneKey(LoneKey::RightCtrl)),
            ..DictationSettings::default()
        };
        assert_eq!(same.validated(), Err(DictationCode::BindingInvalid));
        let parsed: DictationSettings =
            serde_json::from_value(serde_json::json!({"enabled": true})).unwrap_or_default();
        assert_eq!(parsed.cleanup_binding, None, "absent in older settings");
        assert_eq!(
            parsed.overlay_position,
            OverlayPosition::BottomCenter,
            "absent in older settings"
        );
        let top: DictationSettings =
            serde_json::from_value(serde_json::json!({"overlayPosition": "top_right"}))
                .unwrap_or_default();
        assert_eq!(top.overlay_position, OverlayPosition::TopRight);
    }

    #[test]
    fn only_a_new_button_or_turning_on_asks_for_it() {
        let taken = Binding::Shortcut("Ctrl+Alt+D".into());
        let second = Binding::Shortcut("Ctrl+Alt+G".into());
        let on = DictationSettings {
            enabled: true,
            binding: taken.clone(),
            cleanup_binding: Some(second.clone()),
            ..DictationSettings::default()
        };
        // Any other field changes while one of the set buttons is taken.
        assert!(!on.asks_anew_for(&taken));
        assert!(!on.asks_anew_for(&second));
        assert!(on.asks_anew_for(&Binding::LoneKey(LoneKey::RightAlt)), "a new button");
        let off = DictationSettings { enabled: false, ..on };
        assert!(off.asks_anew_for(&taken), "turning dictation on");
    }

    #[test]
    fn settings_live_in_the_account_store() -> AppResult<()> {
        let dir = TempDir::new();
        let store = store_in(&dir.0);
        store.bind_account(store.epoch(), "alice", "de");
        assert_eq!(SettingsStore::load(&store), DictationSettings::default());
        let on = DictationSettings { enabled: true, ..DictationSettings::default() };
        SettingsStore::save(&store, &on)?;
        assert_eq!(SettingsStore::load(&store), on);
        store.save_benchmark(Benchmark { real_time_factor: 0.1, load_seconds: 2.0 })?;
        assert!(store.benchmark().is_some_and(Benchmark::fast_enough));
        store.wipe();
        assert_eq!(SettingsStore::load(&store), DictationSettings::default(), "wiped on sign-out");
        Ok(())
    }
}
