package com.zhiqu;

import org.junit.jupiter.api.Test;
import java.nio.file.Path;

class VisitorAnalyticsTest {
    @Test
    void 匿名访客去重与隐私流量过滤() throws Exception {
        NodeRunner.run(Path.of("src/test/resources/js/visitor-analytics-check.js"),
                Path.of("src/main/resources/static/assets/zhiqu-analytics.js"), NodeRunner.API_JS.toString());
    }
}
