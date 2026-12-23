-- PLG 对外只读分享快照表（与主加密表解耦，支持口令、过期与随时吊销）与办公用户画像扩展列（只做加法）。
CREATE TABLE IF NOT EXISTS share_snapshot (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    token VARCHAR(48) NOT NULL,
    user_id BIGINT NOT NULL,
    resource_type VARCHAR(32) NOT NULL DEFAULT 'WIKI_PAGE',
    resource_id BIGINT NULL,
    title VARCHAR(255) NOT NULL,
    content_markdown MEDIUMTEXT NOT NULL,
    passcode_hash CHAR(64) NULL,
    expires_at DATETIME NULL,
    view_count BIGINT NOT NULL DEFAULT 0,
    revoked_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_share_snapshot_token (token),
    KEY idx_share_snapshot_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

ALTER TABLE sys_user
    ADD COLUMN job_title VARCHAR(100) NULL,
    ADD COLUMN department VARCHAR(100) NULL,
    ADD COLUMN organization VARCHAR(128) NULL;
