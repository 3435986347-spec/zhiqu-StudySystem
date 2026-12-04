package com.zhiqu;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.file.Path;

class LiveActivityRenderingTest {
    @Test
    @DisplayName("当前动作：真实事件、并行步骤、重放不倒退、跨会话隔离与结束清理")
    void 当前动作行为() throws Exception {
        NodeRunner.run(Path.of("src/test/resources/js/live-activity-check.js"),
                Path.of("src/main/resources/static/assets"));
    }
}
