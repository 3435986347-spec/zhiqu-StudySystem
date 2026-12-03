-- 文件夹里的对话记下自己属于哪个文件夹（第二百三十七轮）。
-- 空的是只聊天。旧对话没有这一列的值，仍然只出现在「只聊天」。
ALTER TABLE ai_notebook
    ADD COLUMN folder_path VARCHAR(1024) NULL;
