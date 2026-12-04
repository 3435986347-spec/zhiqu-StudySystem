package com.zhiqu;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertTrue;

class NewChatDraftTest {
    @Test
    @DisplayName("新对话和文件夹加号先留空白草稿，首次发送才创建归档，附件失败可以重试")
    void 延迟创建() throws Exception {
        assertTrue(NodeRunner.run(Path.of("src/test/resources/js/new-chat-draft-check.js"),
                Path.of("src/main/resources/static/assets")));
    }
}
