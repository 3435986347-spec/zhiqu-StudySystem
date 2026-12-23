package com.zhiqu.service.support;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 进程内 + Redis 两层状态协调组件：关闭多后端共库时的去重/会话状态穿透（如 Wiki 草稿去重与 Harness 远程工具状态）。
 * Redis 不可达时静默回退到带过期的本机内存，不拖垮主流程。
 */
@Component
public class DistributedStateStore {

    private final StringRedisTemplate redis;
    private final Map<String, LocalEntry> localValues = new ConcurrentHashMap<>();
    private final Map<String, LocalSet> localSets = new ConcurrentHashMap<>();

    private record LocalEntry(String value, long expiresAtMs) {
    }

    private record LocalSet(Set<String> items, long expiresAtMs) {
    }

    public DistributedStateStore() {
        this(null);
    }

    @Autowired
    public DistributedStateStore(@Autowired(required = false) StringRedisTemplate redis) {
        this.redis = redis;
    }

    public boolean putIfAbsent(String key, String value, Duration ttl) {
        if (redis != null) {
            try {
                Boolean ok = redis.opsForValue().setIfAbsent(key, value, ttl);
                if (ok != null) {
                    return ok;
                }
            } catch (Exception ignored) {
                // fallback to local memory
            }
        }
        long now = System.currentTimeMillis();
        long expires = now + Math.max(1_000L, ttl.toMillis());
        LocalEntry existing = localValues.get(key);
        if (existing != null && existing.expiresAtMs() > now) {
            return false;
        }
        localValues.put(key, new LocalEntry(value, expires));
        return true;
    }

    public String get(String key) {
        if (redis != null) {
            try {
                return redis.opsForValue().get(key);
            } catch (Exception ignored) {
                // fallback to local memory
            }
        }
        LocalEntry entry = localValues.get(key);
        if (entry == null || entry.expiresAtMs() <= System.currentTimeMillis()) {
            localValues.remove(key);
            return null;
        }
        return entry.value();
    }

    public void addToSet(String key, String member, Duration ttl) {
        if (redis != null) {
            try {
                redis.opsForSet().add(key, member);
                redis.expire(key, ttl);
                return;
            } catch (Exception ignored) {
                // fallback to local memory
            }
        }
        long now = System.currentTimeMillis();
        long expires = now + Math.max(1_000L, ttl.toMillis());
        localSets.compute(key, (k, existing) -> {
            Set<String> set = (existing != null && existing.expiresAtMs() > now)
                    ? existing.items() : ConcurrentHashMap.newKeySet();
            set.add(member);
            return new LocalSet(set, expires);
        });
    }

    public boolean setContains(String key, String member) {
        if (redis != null) {
            try {
                Boolean hit = redis.opsForSet().isMember(key, member);
                if (hit != null) {
                    return hit;
                }
            } catch (Exception ignored) {
                // fallback to local memory
            }
        }
        LocalSet set = localSets.get(key);
        if (set == null || set.expiresAtMs() <= System.currentTimeMillis()) {
            localSets.remove(key);
            return false;
        }
        return set.items().contains(member);
    }
}
