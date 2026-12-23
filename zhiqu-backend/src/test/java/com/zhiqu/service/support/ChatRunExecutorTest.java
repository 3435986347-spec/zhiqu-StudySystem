package com.zhiqu.service.support;

import com.zhiqu.common.BusinessException;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ChatRunExecutorTest {

    @Test
    @DisplayName("有界线程池在打满队列时触发明确业务背压拒绝并记录 Micrometer 计数")
    void enforcesBoundedCapacityAndRejectsGracefully() throws Exception {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        ChatRunExecutor pool = new ChatRunExecutor(2, 2, 8, registry);
        CountDownLatch started = new CountDownLatch(2);
        CountDownLatch release = new CountDownLatch(1);
        try {
            // 占满 2 个工作线程 + 8 个队列槽 = 10 个任务
            for (int i = 0; i < 10; i++) {
                pool.execute(() -> {
                    started.countDown();
                    try {
                        release.await(5, TimeUnit.SECONDS);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    }
                });
            }
            assertTrue(started.await(3, TimeUnit.SECONDS));
            BusinessException ex = assertThrows(BusinessException.class, () -> pool.execute(() -> {}));
            assertTrue(ex.getMessage().contains("较多"));
            assertEquals(1L, pool.snapshot().get("rejectedCount"));
            assertEquals(1.0, registry.get("zhiqu.chat.run.rejected").counter().count());
        } finally {
            release.countDown();
            pool.shutdown();
        }
    }
}
