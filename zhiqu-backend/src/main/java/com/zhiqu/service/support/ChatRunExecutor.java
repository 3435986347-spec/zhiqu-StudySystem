package com.zhiqu.service.support;

import com.zhiqu.common.BusinessException;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 有界 AI 对话执行池：替代无界 {@code newCachedThreadPool}，在 2C2G 等受限内存环境防止并发突发造成线程风暴与 OOM。
 */
@Component
public class ChatRunExecutor {

    private final ThreadPoolExecutor executor;
    private final int queueCapacity;
    private final AtomicLong rejectedCount = new AtomicLong();
    private final Counter rejectedCounter;

    public ChatRunExecutor(int corePoolSize, int maxPoolSize, int queueCapacity) {
        this(corePoolSize, maxPoolSize, queueCapacity, null);
    }

    @Autowired
    public ChatRunExecutor(@Value("${app.ai.chat-run.core-pool-size:8}") int corePoolSize,
                           @Value("${app.ai.chat-run.max-pool-size:32}") int maxPoolSize,
                           @Value("${app.ai.chat-run.queue-capacity:128}") int queueCapacity,
                           @Autowired(required = false) MeterRegistry meterRegistry) {
        int safeCore = Math.max(2, corePoolSize);
        int safeMax = Math.max(safeCore, maxPoolSize);
        this.queueCapacity = Math.max(8, queueCapacity);
        AtomicInteger seq = new AtomicInteger(1);
        ThreadFactory tf = r -> {
            Thread t = new Thread(r, "chat-run-" + seq.getAndIncrement());
            t.setDaemon(true);
            return t;
        };
        this.executor = new ThreadPoolExecutor(
                safeCore, safeMax, 60L, TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(this.queueCapacity), tf,
                new ThreadPoolExecutor.AbortPolicy());
        this.executor.allowCoreThreadTimeOut(true);
        if (meterRegistry != null) {
            Gauge.builder("zhiqu.chat.run.active", executor, ThreadPoolExecutor::getActiveCount)
                    .description("Active AI chat run threads").register(meterRegistry);
            Gauge.builder("zhiqu.chat.run.queued", executor, e -> e.getQueue().size())
                    .description("Queued AI chat runs").register(meterRegistry);
            this.rejectedCounter = Counter.builder("zhiqu.chat.run.rejected")
                    .description("Rejected AI chat runs due to bounded pool saturation").register(meterRegistry);
        } else {
            this.rejectedCounter = null;
        }
    }

    public void execute(Runnable task) {
        try {
            executor.execute(task);
        } catch (RejectedExecutionException e) {
            rejectedCount.incrementAndGet();
            if (rejectedCounter != null) {
                rejectedCounter.increment();
            }
            throw new BusinessException("当前同时处理的 AI 对话较多，请稍后再试");
        }
    }

    public Map<String, Object> snapshot() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("activeCount", executor.getActiveCount());
        out.put("poolSize", executor.getPoolSize());
        out.put("maxPoolSize", executor.getMaximumPoolSize());
        out.put("queueSize", executor.getQueue().size());
        out.put("queueCapacity", queueCapacity);
        out.put("rejectedCount", rejectedCount.get());
        return out;
    }

    @PreDestroy
    public void shutdown() {
        executor.shutdown();
    }
}
