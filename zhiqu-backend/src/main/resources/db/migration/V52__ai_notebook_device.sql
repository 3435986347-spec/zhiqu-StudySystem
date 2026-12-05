-- 文件夹里的对话属于创建它的那台设备（第二百五十四轮）。只聊天不按设备分：这一列空的照旧所有设备都能看到。
-- 旧数据没有设备号，页面仍按「这台电脑知道这个文件夹」来认，见 assets/pages/ai-assistant.js 的 folderChatVisible。
ALTER TABLE ai_notebook
    ADD COLUMN device_id VARCHAR(64) NULL;
