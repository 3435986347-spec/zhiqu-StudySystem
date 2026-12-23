package com.zhiqu.service.support;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.ListOperations;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.web.servlet.mvc.method.annotation.ResponseBodyEmitter;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class ChatRunHubRedisReplayTest {

    private static final class CollectingEmitter extends SseEmitter {
        final List<String> frames = new ArrayList<>();
        boolean completed;

        @Override
        public void send(SseEventBuilder builder) {
            StringBuilder sb = new StringBuilder();
            for (ResponseBodyEmitter.DataWithMediaType part : builder.build()) {
                sb.append(part.getData());
            }
            frames.add(sb.toString());
        }

        @Override
        public void complete() {
            completed = true;
        }
    }

    @Test
    @DisplayName("实例 B 内存没有该 runId 时，从 Redis 镜像按 after 续播全部增量并收尾")
    void replaysFramesFromRedisAcrossInstances() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ListOperations<String, String> listOps = mock(ListOperations.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> valOps = mock(ValueOperations.class);
        when(redis.opsForList()).thenReturn(listOps);
        when(redis.opsForValue()).thenReturn(valOps);

        List<String> backing = new ArrayList<>();
        when(listOps.rightPush(eq("zhiqu:chat:run:99:frames"), any())).thenAnswer(inv -> {
            backing.add(inv.getArgument(1));
            return (long) backing.size();
        });
        when(listOps.range(eq("zhiqu:chat:run:99:frames"), anyLong(), anyLong())).thenAnswer(inv -> new ArrayList<>(backing));
        when(valOps.get("zhiqu:chat:run:99:finished")).thenReturn("1");

        // 实例 A 写入帧并收尾
        ChatRunHub instanceA = new ChatRunHub(new ObjectMapper(), redis);
        ChatRunHub.LiveRun run = instanceA.open(99L, t -> true);
        run.emit("message.delta", Map.of("text", "第一句"));
        run.emit("message.delta", Map.of("text", "第二句"));
        run.emit("done", Map.of("ok", true));
        instanceA.finish(99L);

        // 实例 B 内存为空，仍可从 Redis 回放 after=1 的帧
        ChatRunHub instanceB = new ChatRunHub(new ObjectMapper(), redis);
        CollectingEmitter emitter = new CollectingEmitter();
        ChatRunHub.Attach attach = instanceB.attach(99L, emitter, 1L);

        assertEquals(ChatRunHub.Attach.FINISHED, attach);
        assertTrue(emitter.completed);
        assertEquals(2, emitter.frames.size());
        assertTrue(emitter.frames.get(0).contains("第二句"));
        assertTrue(emitter.frames.get(1).contains("event:done"));
    }

    @Test
    @DisplayName("DistributedStateStore 无 Redis 时自动回退到带 TTL 的本地去重与集合存储")
    void distributedStateStoreFallsBackLocally() {
        DistributedStateStore store = new DistributedStateStore(null);
        assertTrue(store.putIfAbsent("k1", "v1", Duration.ofMinutes(5)));
        assertFalse(store.putIfAbsent("k1", "v2", Duration.ofMinutes(5)));
        assertEquals("v1", store.get("k1"));

        store.addToSet("wiki:read:u1", "42", Duration.ofMinutes(5));
        assertTrue(store.setContains("wiki:read:u1", "42"));
        assertFalse(store.setContains("wiki:read:u1", "99"));
    }
}
