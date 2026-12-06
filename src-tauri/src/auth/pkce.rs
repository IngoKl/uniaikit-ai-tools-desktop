//! PKCE (RFC 7636, `S256` only) and the OAuth `state` value.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::RngCore;
use sha2::{Digest, Sha256};

/// A code verifier with its `S256` challenge.
pub struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

fn random_token(bytes: usize) -> String {
    let mut buffer = vec![0_u8; bytes];
    rand::rng().fill_bytes(&mut buffer);
    URL_SAFE_NO_PAD.encode(buffer)
}

/// The `S256` challenge for a verifier: `BASE64URL(SHA256(verifier))`.
pub fn challenge_for(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

impl Pkce {
    /// 32 random bytes give a 43-character verifier, the minimum RFC 7636 allows.
    pub fn generate() -> Self {
        let verifier = random_token(32);
        let challenge = challenge_for(&verifier);
        Self { verifier, challenge }
    }
}

/// An unguessable `state` that ties the redirect to this sign-in attempt.
pub fn generate_state() -> String {
    random_token(24)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_an_independently_computed_challenge() {
        // Computed with Python:
        // base64.urlsafe_b64encode(hashlib.sha256(v.encode()).digest()).rstrip(b"=")
        assert_eq!(
            challenge_for("dBjftJeZ4CVP-mJ92K1Gq-tG4lmmnD-MoStdxMyF8pmBDE7LkEAWb0eoqsx0UOosw"),
            "7VLeCyUSkp57sI7qWwhKpRXhEUvAK86iNNk_FTs0yp0"
        );
    }

    #[test]
    fn generates_valid_unique_verifiers() {
        let a = Pkce::generate();
        let b = Pkce::generate();
        assert_eq!(a.verifier.len(), 43);
        assert!(a.verifier.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert_ne!(a.verifier, b.verifier);
        assert_eq!(a.challenge, challenge_for(&a.verifier));
    }

    #[test]
    fn state_is_long_enough_for_the_contract() {
        assert!(generate_state().len() >= 16);
    }
}
