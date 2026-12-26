-- 可信账号里程碑仅由服务端成功的业务路径写入；旧事件、公开上报保留 NULL。
-- 多次注册/聊天/确认、跨设备、并发重试均按账号和阶段去重。
ALTER TABLE product_funnel_event
    ADD COLUMN milestone_key VARCHAR(96) NULL,
    ADD UNIQUE KEY uk_funnel_milestone (milestone_key);
