-- 第二百六十五轮：代码工具循环（服务器上跑的那一份）结束时宿主报的上下文占用，按对话存一份。
-- 页面空闲时「工具」那一类要用它：宿主每次跑完就删掉自己的临时目录，下一次请求带不上工具调用，但工具表是稳定的。
-- 只做加法：可空列，老数据照样合法。
ALTER TABLE ai_conversation
    ADD COLUMN context_usage_json TEXT NULL;
