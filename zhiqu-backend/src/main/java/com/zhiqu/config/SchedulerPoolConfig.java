package com.zhiqu.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.SchedulingConfigurer;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.scheduling.config.ScheduledTaskRegistrar;

/**
 * 隔离定时任务线程池配置：替换 Spring 默认的单线程调度器，防止 RAG 索引、提醒推送、
 * 断连恢复与冷数据归档等 7 组 {@code @Scheduled} 任务互相串行阻塞。
 */
@Configuration
@ConditionalOnProperty(name = "app.scheduling.enabled", havingValue = "true", matchIfMissing = true)
public class SchedulerPoolConfig implements SchedulingConfigurer {

    private static final Logger log = LoggerFactory.getLogger(SchedulerPoolConfig.class);

    private final int poolSize;

    public SchedulerPoolConfig(@Value("${app.scheduling.pool-size:4}") int poolSize) {
        this.poolSize = Math.max(2, Math.min(16, poolSize));
    }

    @Override
    public void configureTasks(ScheduledTaskRegistrar taskRegistrar) {
        ThreadPoolTaskScheduler scheduler = new ThreadPoolTaskScheduler();
        scheduler.setPoolSize(poolSize);
        scheduler.setThreadNamePrefix("zhiqu-sched-");
        scheduler.setWaitForTasksToCompleteOnShutdown(true);
        scheduler.setAwaitTerminationSeconds(30);
        scheduler.setErrorHandler(t -> log.warn("定时任务执行异常（已被调度池隔离）：{}", t.toString()));
        scheduler.initialize();
        taskRegistrar.setTaskScheduler(scheduler);
    }

    public int poolSize() {
        return poolSize;
    }
}
