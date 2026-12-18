//! Where the refresh token lives.
//!
//! In the app: Windows Credential Manager, through `keyring`. The refresh
//! token never leaves the Rust core; the web view only ever sees short-lived
//! access tokens. Tests use the in-memory store.
//!
//! One credential per instance: a token can only ever be sent to the
//! instance that issued it.

use url::Url;

use crate::config::{self, CREDENTIAL_SERVICE};
use crate::error::AppResult;

pub trait RefreshTokenStore: Send + Sync {
    fn load(&self) -> AppResult<Option<String>>;
    fn save(&self, token: &str) -> AppResult<()>;
    fn delete(&self) -> AppResult<()>;
}

/// Windows Credential Manager (generic credential "UniAiKit Desktop", one
/// account per instance).
pub struct KeyringStore {
    account: String,
}

impl KeyringStore {
    pub fn for_instance(platform: &Url) -> Self {
        Self { account: format!("refresh-token {}", config::base_string(platform)) }
    }

    fn entry(&self) -> AppResult<keyring::Entry> {
        Ok(keyring::Entry::new(CREDENTIAL_SERVICE, &self.account)?)
    }
}

impl RefreshTokenStore for KeyringStore {
    fn load(&self) -> AppResult<Option<String>> {
        match self.entry()?.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    fn save(&self, token: &str) -> AppResult<()> {
        Ok(self.entry()?.set_password(token)?)
    }

    fn delete(&self) -> AppResult<()> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.into()),
        }
    }
}

/// For tests.
#[cfg(test)]
#[derive(Default)]
pub struct MemoryStore {
    token: std::sync::Mutex<Option<String>>,
}

#[cfg(test)]
impl MemoryStore {
    fn lock(&self) -> AppResult<std::sync::MutexGuard<'_, Option<String>>> {
        self.token
            .lock()
            .map_err(|_| crate::error::AppError::Internal("token store poisoned".into()))
    }
}

#[cfg(test)]
impl RefreshTokenStore for MemoryStore {
    fn load(&self) -> AppResult<Option<String>> {
        Ok(self.lock()?.clone())
    }

    fn save(&self, token: &str) -> AppResult<()> {
        *self.lock()? = Some(token.to_owned());
        Ok(())
    }

    fn delete(&self) -> AppResult<()> {
        *self.lock()? = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_store_round_trip() -> AppResult<()> {
        let store = MemoryStore::default();
        assert_eq!(store.load()?, None);
        store.save("uakd_rt_1")?;
        assert_eq!(store.load()?.as_deref(), Some("uakd_rt_1"));
        store.delete()?;
        assert_eq!(store.load()?, None);
        Ok(())
    }
}
