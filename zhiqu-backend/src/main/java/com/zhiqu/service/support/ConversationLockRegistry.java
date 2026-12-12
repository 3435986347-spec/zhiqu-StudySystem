package com.zhiqu.service.support;

import com.zhiqu.common.BusinessException;
import com.zhiqu.service.concurrency.RedisDistributedLockService;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;

/**
 * 用户级会话互斥锁：串行化同一用户的「会话解析+消息落库 / 清空记忆 / 删除 Notebook」临界区，
 * 防止慢模型请求返回后向已被清空/删除的会话补写消息（复活会话时旧写入会诡异重现）。
 *
 * <p>本进程内先按 userId 取条带锁；再取一把 Redis 分布式锁（{@link RedisDistributedLockService}），
 * 几个后端连同一个库时也能串行（第三百零一轮 G8）。Redis 不可用时那把锁退回进程内，
 * 和原来的行为一致。临界区内只做短 DB 操作，绝不在持锁期间等待模型。
 */
@Component
public class ConversationLockRegistry {

    private static final int STRIPE_COUNT = 64;
    private static final long WAIT_MS = 30_000;
    private static final Duration LOCK_TTL = Duration.ofSeconds(60);

    private final ReentrantLock[] stripes;
    private final RedisDistributedLockService redisLocks;
    /** 同一个线程可能嵌套拿同一用户的锁：记一层重入深度，不对 Redis 重复加锁。 */
    private final ThreadLocal<Map<Long, Integer>> held = ThreadLocal.withInitial(HashMap::new);

    public ConversationLockRegistry(RedisDistributedLockService redisLocks) {
        this.redisLocks = redisLocks;
        stripes = new ReentrantLock[STRIPE_COUNT];
        for (int i = 0; i < STRIPE_COUNT; i++) {
            stripes[i] = new ReentrantLock();
        }
    }

    private ReentrantLock lockFor(Long userId) {
        long id = userId == null ? 0L : userId;
        return stripes[(int) Math.floorMod(id, STRIPE_COUNT)];
    }

    public <T> T withUserLock(Long userId, Supplier<T> action) {
        Long key = userId == null ? 0L : userId;
        Map<Long, Integer> mine = held.get();
        int depth = mine.getOrDefault(key, 0);
        if (depth > 0) {
            mine.put(key, depth + 1);
            try {
                return action.get();
            } finally {
                int left = mine.getOrDefault(key, depth + 1) - 1;
                if (left <= 0) mine.remove(key); else mine.put(key, left);
            }
        }
        ReentrantLock local = lockFor(userId);
        local.lock();
        RedisDistributedLockService.LockHandle distributed = null;
        try {
            long deadline = System.currentTimeMillis() + WAIT_MS;
            String redisKey = "zhiqu:conversation-lock:" + key;
            while (distributed == null) {
                distributed = redisLocks.tryLock(redisKey, LOCK_TTL);
                if (distributed != null) break;
                if (System.currentTimeMillis() > deadline) {
                    throw new BusinessException("这个账号的会话正在被另一个请求处理，请稍后再试");
                }
                try {
                    Thread.sleep(20);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new BusinessException("等待会话锁被中断");
                }
            }
            mine.put(key, 1);
            return action.get();
        } finally {
            mine.remove(key);
            if (distributed != null) redisLocks.unlock(distributed);
            local.unlock();
        }
    }

    public void runWithUserLock(Long userId, Runnable action) {
        withUserLock(userId, () -> {
            action.run();
            return null;
        });
    }
}
