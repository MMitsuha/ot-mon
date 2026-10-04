use aes::cipher::{BlockEncryptMut, KeyIvInit, block_padding::Pkcs7};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use md5::{Digest as _, Md5};
use rand::Rng;
use rsa::{Oaep, RsaPublicKey, pkcs8::DecodePublicKey};
use sha1::Sha1;

use crate::api::types::{EncryptedRequest, NetworkLineEntry};
use crate::error::{OtMonError, Result};

const RSA_PUBLIC_KEY_PEM: &str = "-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCzxrU88w3L8WhJWNYlWciyr6Et
8PgdiMT5A0CJGJ73M8B1qB9TzrJIs8Q9CdgFd90enB9QBw7tZzC79XO+MLWcSECy
GUYJUd8bUaVQowBgiS6ugFa/9XlNWX8Emj681kWFRCbEiQzDmwvg33vEA4HaK1e2
LdNEOC+bK2+C9bzz8QIDAQAB
-----END PUBLIC KEY-----";

const SIGNING_KEY: &str = "GZdfQTVtx7xib71FqIyWrUhwzqZ55KJo";
const RANDOM_CHARSET: &[u8] = b"ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678";
const PASSPHRASE_LEN: usize = 16;
const OPENSSL_SALT_MAGIC: &[u8] = b"Salted__";

type Aes256CbcEnc = cbc::Encryptor<aes::Aes256>;

/// 加密完整的 API 请求
pub fn encrypt_request(entries: &[NetworkLineEntry]) -> Result<EncryptedRequest> {
    let passphrase = random_passphrase();

    // JSON 序列化（紧凑格式，与 Python separators=(",",":") 一致）
    let plaintext = serde_json::to_string(entries)?;
    let account_info = aes_encrypt_cryptojs(&plaintext, &passphrase);
    let key = rsa_encrypt(&passphrase)?;

    let nonastr = uuid::Uuid::new_v4().to_string();
    let timestamp = chrono::Utc::now().timestamp();
    let sign = generate_sign(&[
        ("nonastr", &nonastr),
        ("timestamp", &timestamp.to_string()),
        ("account_info", &account_info),
        ("key", &key),
    ]);

    Ok(EncryptedRequest {
        nonastr,
        timestamp,
        account_info,
        key,
        sign,
    })
}

/// OpenSSL EVP_BytesToKey (MD5, 1 iteration) — CryptoJS 默认密钥派生
fn evp_bytes_to_key(password: &[u8], salt: &[u8]) -> ([u8; 32], [u8; 16]) {
    let mut derived = Vec::with_capacity(48);
    let mut block = Vec::new();

    while derived.len() < 48 {
        block = Md5::new()
            .chain_update(&block)
            .chain_update(password)
            .chain_update(salt)
            .finalize()
            .to_vec();
        derived.extend_from_slice(&block);
    }

    let mut key = [0u8; 32];
    let mut iv = [0u8; 16];
    key.copy_from_slice(&derived[..32]);
    iv.copy_from_slice(&derived[32..48]);
    (key, iv)
}

/// AES-256-CBC 加密 (CryptoJS OpenSSL 格式: Base64("Salted__" + salt + ciphertext))
fn aes_encrypt_cryptojs(plaintext: &str, passphrase: &str) -> String {
    let salt: [u8; 8] = rand::rng().random();
    aes_encrypt_cryptojs_with_salt(plaintext, passphrase, &salt)
}

fn aes_encrypt_cryptojs_with_salt(plaintext: &str, passphrase: &str, salt: &[u8; 8]) -> String {
    let (key, iv) = evp_bytes_to_key(passphrase.as_bytes(), salt);
    let ciphertext = Aes256CbcEnc::new(&key.into(), &iv.into())
        .encrypt_padded_vec_mut::<Pkcs7>(plaintext.as_bytes());

    BASE64.encode([OPENSSL_SALT_MAGIC, &salt[..], &ciphertext].concat())
}

/// RSA-OAEP (SHA-1) 加密
fn rsa_encrypt(plaintext: &str) -> Result<String> {
    let public_key = RsaPublicKey::from_public_key_pem(RSA_PUBLIC_KEY_PEM)
        .map_err(|e| OtMonError::Crypto(format!("RSA 公钥解析失败: {e}")))?;

    // rsa crate 用 rand_core 0.6，需要用它自己的 OsRng
    let encrypted = public_key
        .encrypt(
            &mut rsa::rand_core::OsRng,
            Oaep::new::<Sha1>(),
            plaintext.as_bytes(),
        )
        .map_err(|e| OtMonError::Crypto(format!("RSA 加密失败: {e}")))?;

    Ok(BASE64.encode(encrypted))
}

/// 生成随机口令 (字符集与设备前端一致)
fn random_passphrase() -> String {
    let mut rng = rand::rng();
    (0..PASSPHRASE_LEN)
        .map(|_| RANDOM_CHARSET[rng.random_range(0..RANDOM_CHARSET.len())] as char)
        .collect()
}

/// MD5 签名: 参数按 key 排序 → "k1=v1&k2=v2&key=SIGNING_KEY" → MD5
fn generate_sign(params: &[(&str, &str)]) -> String {
    let mut sorted = params.to_vec();
    sorted.sort_by_key(|&(name, _)| name);

    let mut sign_str: String = sorted
        .iter()
        .filter(|&&(name, _)| name != "sign")
        .map(|(name, value)| format!("{name}={value}&"))
        .collect();
    sign_str.push_str("key=");
    sign_str.push_str(SIGNING_KEY);

    format!("{:x}", Md5::digest(sign_str.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::types::NetworkLineMinimal;

    // Vectors produced independently with OpenSSL 3:
    //   openssl enc -aes-256-cbc -md md5 -S 0001020304050607 -pass pass:ABCDEFGHJKMNPQRS -P
    const PASSPHRASE: &str = "ABCDEFGHJKMNPQRS";
    const SALT: [u8; 8] = [0, 1, 2, 3, 4, 5, 6, 7];
    const PLAINTEXT: &str =
        r#"[{"vlanid":0,"nic":"eth1","macaddr":"02:11:22:33:44:55","qinq":""}]"#;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn derives_the_openssl_md5_key_and_iv() {
        let (key, iv) = evp_bytes_to_key(PASSPHRASE.as_bytes(), &SALT);
        assert_eq!(
            hex(&key),
            "4d7466b4e44942eec5bf04b28de228eb25608a7ead69cb89b996c447d191982c"
        );
        assert_eq!(hex(&iv), "5469227d4d143b9c103b84f0d45107cd");
    }

    #[test]
    fn produces_the_cryptojs_salted_envelope() {
        assert_eq!(
            aes_encrypt_cryptojs_with_salt(PLAINTEXT, PASSPHRASE, &SALT),
            "U2FsdGVkX18AAQIDBAUGB5m4mvs0q9UpWrSGoc5HfUdhl+JFAKOLsHnaTeD2xd3e1EE/\
             l+/PG+HBsCi9EjHMz/Svcr8m87zWaQftLw8RxdziI58s47rk2p1OtKehM0F9"
        );
    }

    #[test]
    fn signs_sorted_parameters_with_the_static_key() {
        // md5("account_info=A&key=K&nonastr=N&timestamp=1700000000&key=<SIGNING_KEY>")
        let sign = generate_sign(&[
            ("nonastr", "N"),
            ("timestamp", "1700000000"),
            ("account_info", "A"),
            ("key", "K"),
        ]);
        assert_eq!(sign, "d8db3d49b3a0e62c0be6d0be7ea50fdd");
    }

    #[test]
    fn passphrases_use_the_device_charset() {
        let passphrase = random_passphrase();
        assert_eq!(passphrase.len(), 16);
        assert!(
            passphrase
                .bytes()
                .all(|byte| RANDOM_CHARSET.contains(&byte))
        );
    }

    #[test]
    fn encrypted_request_is_signed_over_its_own_fields() {
        let entries = [NetworkLineMinimal::new("eth1", "02:11:22:33:44:55").into()];
        let request = encrypt_request(&entries).unwrap();

        let timestamp = request.timestamp.to_string();
        assert_eq!(
            request.sign,
            generate_sign(&[
                ("nonastr", &request.nonastr),
                ("timestamp", &timestamp),
                ("account_info", &request.account_info),
                ("key", &request.key),
            ])
        );
        assert!(request.account_info.starts_with("U2FsdGVkX1"));
        // RSA-1024 OAEP output is always one 128-byte block.
        assert_eq!(BASE64.decode(&request.key).unwrap().len(), 128);
        assert!(uuid::Uuid::parse_str(&request.nonastr).is_ok());
    }
}
