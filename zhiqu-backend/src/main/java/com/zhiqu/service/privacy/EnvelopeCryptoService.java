package com.zhiqu.service.privacy;

import com.zhiqu.common.DecryptFailedException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 两级信封加密（Envelope Encryption：DEK + 版本化 KEK）：
 * - 每条载荷或租户使用独立随机 256-bit DEK 加密，KEK 仅包裹 DEK；
 * - 密钥轮换（{@link #rewrapEnvelope}）只需重包 32 字节 DEK，无需重写大体积密文；
 * - 同时向下兼容既有 {@link AesGcmCipher} 密文解密，支持平滑双轨演进。
 */
@Service
public class EnvelopeCryptoService {

    private static final String PREFIX = "env:v1:";
    private static final String ALGO = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;
    private static final int IV_BYTES = 12;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final Map<Integer, SecretKeySpec> keks = new ConcurrentHashMap<>();
    private final int activeVersion;
    private final SensitiveCryptoService legacyCrypto;

    public EnvelopeCryptoService(@Value("${app.crypto.master-key}") String masterKey,
                                 SensitiveCryptoService legacyCrypto) {
        this.legacyCrypto = legacyCrypto;
        this.activeVersion = 1;
        this.keks.put(1, deriveKey(masterKey, "zhiqu-kek-v1"));
    }

    /** 注册新版本 KEK（如对接 KMS / 密钥轮换窗口）。 */
    public void registerKek(int version, String rawKekMaterial) {
        if (version < 1 || rawKekMaterial == null || rawKekMaterial.length() < 24) {
            throw new IllegalArgumentException("Invalid KEK version or material");
        }
        keks.put(version, deriveKey(rawKekMaterial, "zhiqu-kek-v" + version));
    }

    public String encryptEnvelope(String plaintext) {
        return encryptEnvelope(plaintext, activeVersion);
    }

    public String encryptEnvelope(String plaintext, int kekVersion) {
        if (plaintext == null) {
            return null;
        }
        SecretKeySpec kek = requireKek(kekVersion);
        byte[] dekBytes = new byte[32];
        RANDOM.nextBytes(dekBytes);
        SecretKeySpec dek = new SecretKeySpec(dekBytes, "AES");
        byte[] wrappedDek = gcmEncrypt(kek, dekBytes);
        byte[] cipherPayload = gcmEncrypt(dek, plaintext.getBytes(StandardCharsets.UTF_8));
        Base64.Encoder b64 = Base64.getEncoder();
        return PREFIX + kekVersion + ":" + b64.encodeToString(wrappedDek) + ":" + b64.encodeToString(cipherPayload);
    }

    public String decrypt(String value) {
        if (value == null || value.isEmpty()) {
            return value;
        }
        if (!value.startsWith(PREFIX)) {
            return legacyCrypto != null && legacyCrypto.isEncrypted(value) ? legacyCrypto.decrypt(value) : value;
        }
        String[] parts = value.substring(PREFIX.length()).split(":", 3);
        if (parts.length != 3) {
            throw new DecryptFailedException("信封密文格式损坏");
        }
        try {
            int version = Integer.parseInt(parts[0]);
            SecretKeySpec kek = requireKek(version);
            Base64.Decoder b64 = Base64.getDecoder();
            byte[] dekBytes = gcmDecrypt(kek, b64.decode(parts[1]));
            SecretKeySpec dek = new SecretKeySpec(dekBytes, "AES");
            byte[] plainBytes = gcmDecrypt(dek, b64.decode(parts[2]));
            return new String(plainBytes, StandardCharsets.UTF_8);
        } catch (DecryptFailedException e) {
            throw e;
        } catch (Exception e) {
            throw new DecryptFailedException("信封密文解密失败：" + e.getMessage());
        }
    }

    /**
     * 零重写主密文的密钥轮换：仅用旧 KEK 解包 DEK 并以目标 KEK 重新包裹，主体密文原字节保持不动。
     */
    public String rewrapEnvelope(String envelope, int targetKekVersion) {
        if (envelope == null || !envelope.startsWith(PREFIX)) {
            throw new IllegalArgumentException("Not an envelope ciphertext");
        }
        String[] parts = envelope.substring(PREFIX.length()).split(":", 3);
        if (parts.length != 3) {
            throw new DecryptFailedException("信封密文格式损坏");
        }
        try {
            int oldVersion = Integer.parseInt(parts[0]);
            if (oldVersion == targetKekVersion) {
                return envelope;
            }
            SecretKeySpec oldKek = requireKek(oldVersion);
            SecretKeySpec newKek = requireKek(targetKekVersion);
            byte[] dekBytes = gcmDecrypt(oldKek, Base64.getDecoder().decode(parts[1]));
            byte[] rewrappedDek = gcmEncrypt(newKek, dekBytes);
            return PREFIX + targetKekVersion + ":" + Base64.getEncoder().encodeToString(rewrappedDek) + ":" + parts[2];
        } catch (DecryptFailedException e) {
            throw e;
        } catch (Exception e) {
            throw new DecryptFailedException("信封 DEK 重包失败：" + e.getMessage());
        }
    }

    public static boolean isEnvelope(String value) {
        return value != null && value.startsWith(PREFIX);
    }

    private SecretKeySpec requireKek(int version) {
        SecretKeySpec kek = keks.get(version);
        if (kek == null) {
            throw new DecryptFailedException("找不到 KEK 版本 v" + version);
        }
        return kek;
    }

    private static SecretKeySpec deriveKey(String material, String domain) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            md.update(domain.getBytes(StandardCharsets.UTF_8));
            md.update((byte) ':');
            byte[] key = md.digest(material.getBytes(StandardCharsets.UTF_8));
            return new SecretKeySpec(key, "AES");
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] gcmEncrypt(SecretKeySpec key, byte[] plain) {
        try {
            byte[] iv = new byte[IV_BYTES];
            RANDOM.nextBytes(iv);
            Cipher c = Cipher.getInstance(ALGO);
            c.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] enc = c.doFinal(plain);
            byte[] out = new byte[iv.length + enc.length];
            System.arraycopy(iv, 0, out, 0, iv.length);
            System.arraycopy(enc, 0, out, iv.length, enc.length);
            return out;
        } catch (Exception e) {
            throw new IllegalStateException("AES-GCM encrypt failed", e);
        }
    }

    private static byte[] gcmDecrypt(SecretKeySpec key, byte[] packed) throws Exception {
        if (packed.length <= IV_BYTES + 16) {
            throw new DecryptFailedException("密文长度非法");
        }
        byte[] iv = new byte[IV_BYTES];
        byte[] enc = new byte[packed.length - IV_BYTES];
        System.arraycopy(packed, 0, iv, 0, IV_BYTES);
        System.arraycopy(packed, IV_BYTES, enc, 0, enc.length);
        Cipher c = Cipher.getInstance(ALGO);
        c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        return c.doFinal(enc);
    }
}
