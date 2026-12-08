import { PII_KEY_MANAGEMENT_STATUS, type PiiCryptoPort } from '@sgx/domain-rules/masking-guard';
import { blindIndexPii, decryptPii, encryptPii } from './auth-crypto';

/**
 * `#82` PII 加密/盲索引端口在内部认证模块的落地实现（P-01 §5.1）。
 * 密钥仍由 `AUTH_PII_KEY` 注入；密钥管理方案与轮转周期（TBD-AUTH-10）待确认，故仅暴露既有能力，不写死方案。
 */
export class AuthPiiCryptoAdapter implements PiiCryptoPort {
  readonly keyManagementStatus = PII_KEY_MANAGEMENT_STATUS;

  encrypt(plaintext: string): string {
    return encryptPii(plaintext);
  }

  decrypt(ciphertext: string): string {
    return decryptPii(ciphertext);
  }

  hmacBlindIndex(normalizedValue: string): string {
    return blindIndexPii(normalizedValue);
  }
}