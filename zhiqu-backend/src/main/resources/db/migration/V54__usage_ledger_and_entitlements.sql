-- 商业化底座：统一三端（Web / Desktop / CLI）用量账本与账号级配额权益表。
-- 只做加法，不影响老数据；允许运营方安全开启系统默认模型免费试用而不会因开放注册刷爆账单。
CREATE TABLE IF NOT EXISTS user_entitlement (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_id BIGINT NOT NULL,
    plan_tier VARCHAR(32) NOT NULL DEFAULT 'FREE',
    monthly_system_token_quota BIGINT NOT NULL DEFAULT 200000,
    daily_system_token_quota BIGINT NOT NULL DEFAULT 50000,
    bonus_system_tokens BIGINT NOT NULL DEFAULT 0,
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uk_user_entitlement_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS ai_usage_ledger (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_id BIGINT NOT NULL,
    channel VARCHAR(32) NOT NULL,
    owner_type VARCHAR(16) NOT NULL DEFAULT 'USER',
    model_id BIGINT NULL,
    model_name VARCHAR(128) NULL,
    prompt_tokens INT NOT NULL DEFAULT 0,
    completion_tokens INT NOT NULL DEFAULT 0,
    cached_tokens INT NULL,
    estimated_cost_micro_cny BIGINT NOT NULL DEFAULT 0,
    estimated TINYINT(1) NOT NULL DEFAULT 0,
    conversation_id BIGINT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_usage_ledger_user_time (user_id, created_at),
    KEY idx_usage_ledger_user_owner_time (user_id, owner_type, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
