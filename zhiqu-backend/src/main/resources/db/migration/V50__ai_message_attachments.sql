-- 用户发出去的那条消息上挂了哪些文件（第二百三十四轮）。
-- 只记 id、标题和类型，不记路径。空的旧消息保持 NULL，照样合法。
ALTER TABLE ai_message
    ADD COLUMN attachments_json TEXT NULL;
