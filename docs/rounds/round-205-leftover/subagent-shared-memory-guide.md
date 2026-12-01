# 子 Agent 共享内存系统指南

## 概述
新增的共享内存系统允许子 agent 之间安全地共享发现、协调工作、避免冲突。每个子 agent 可以通过 `sharedMemory` 对象访问共享存储。

## 核心功能

### 1. 键值存储
子 agent 可以设置和获取共享键值对：

```javascript
// 设置值（可选加锁）
const result = sharedMemory.set('errors:moduleX', '找不到依赖 axios', { lock: true });

// 获取值（可选加读锁）
const result = sharedMemory.get('errors:moduleX', { readLock: true });
```

### 2. 锁机制
- **写锁**：防止其他 agent 修改
- **读锁**：允许多个 reader，阻止 writer
- **自动冲突检测**：尝试访问被锁资源时记录冲突

### 3. 冲突检测
系统自动检测：
- 多个 agent 修改同一文件
- 锁冲突
- 共享内存访问冲突

### 4. 协调建议
主 agent 可以获取协调建议：
```javascript
const advice = subagents.coordinationAdvice();
// 返回如："有 2 个文件被多个子 agent 同时改动：src/utils.js、src/api.js。建议按目录或模块分给不同的 agent。"
```

## 使用场景

### 场景1：共享错误发现
```javascript
// Agent A 发现错误
sharedMemory.set('error:auth', 'JWT 密钥配置错误，见 config/auth.js:15', { lock: true });

// Agent B 可以读取
const error = sharedMemory.get('error:auth');
// 避免重复排查同一问题
```

### 场景2：协调文件修改
```javascript
// 修改文件前声明
sharedMemory.set('file:src/api.js', 'worker-1 正在重构', { lock: true });

// 其他 agent 看到后会避免冲突
```

### 场景3：汇总发现
```javascript
// 收集所有发现的性能问题
const existing = sharedMemory.get('performance:issues') || { value: [] };
sharedMemory.set('performance:issues', [...existing.value, '数据库查询 N+1 问题']);
```

## API 参考

### sharedMemory.set(key, value, options)
- `key`: 字符串键名
- `value`: 任意 JSON 可序列化值
- `options.lock`: 布尔值，是否加写锁
- 返回: `{ ok: boolean, conflict?: string, changed?: boolean, previous?: any }`

### sharedMemory.get(key, options)
- `key`: 字符串键名
- `options.readLock`: 布尔值，是否加读锁
- 返回: `{ ok: boolean, conflict?: string, value?: any }`

### sharedMemory.unlock(key)
- 释放自己加的锁
- 返回: `{ ok: boolean, conflict?: string }`

### sharedMemory.myLocks()
- 返回自己持有的所有锁的键名数组

## 最佳实践

### 1. 键名约定
使用有意义的命名空间：
- `errors:<模块>` - 错误信息
- `files:<路径>` - 文件状态
- `data:<类型>` - 共享数据
- `locks:<资源>` - 显式锁

### 2. 锁使用
- 短期操作：用完立即 unlock
- 长期占用：定期检查是否需要保持
- 避免死锁：按固定顺序获取锁

### 3. 冲突处理
- 监听协调建议
- 主动检查共享状态
- 设计无冲突的工作分配

### 4. 性能考虑
- 避免大量小键值
- 及时清理不再需要的锁
- 使用批量操作减少冲突

## 示例：并行重构

```javascript
// 主 agent 派两个 worker 重构不同模块
await spawn_agent({
  role: 'worker',
  task: '重构用户模块，用 sharedMemory 声明修改的文件'
});

await spawn_agent({
  role: 'worker', 
  task: '重构订单模块，先检查 sharedMemory 避免冲突'
});

// 子 agent 1（用户模块）
sharedMemory.set('file:src/user/', 'worker-1 正在重构', { lock: true });
// ... 执行重构 ...
sharedMemory.unlock('file:src/user/');

// 子 agent 2（订单模块）  
const status = sharedMemory.get('file:src/user/');
if (status.conflict) {
  // 等待或选择其他文件
}
```

## 监控和调试

### 状态查看
```javascript
const status = subagents.sharedMemoryStatus();
console.log(`共享内存大小: ${status.size}`);
console.log(`活跃锁: ${status.locked}`);
console.log(`最近冲突: ${status.recentConflicts.length}`);
```

### 冲突分析
冲突记录包含：
- 冲突键
- 冲突描述
- 时间戳
- 涉及 agent

### 性能指标
- 共享内存访问频率
- 锁等待时间
- 冲突发生率
- 协调建议采纳率

## 迁移指南

### 现有代码兼容
- 现有子 agent 代码无需修改
- 共享内存功能为可选增强
- 逐步采用，不影响现有工作流

### 渐进式采用
1. 先用于错误共享
2. 再用于文件协调
3. 最后用于复杂数据共享

## 限制和注意事项

### 技术限制
- 值必须 JSON 可序列化
- 内存仅限同一会话内
- 子 agent 停止后锁自动释放

### 安全考虑
- 子 agent 只能访问共享内存，不能直接通信
- 锁机制防止数据竞争
- 冲突检测避免死锁

### 性能影响
- 额外内存开销
- 锁管理开销
- 冲突检测开销

## 未来扩展

### 计划功能
1. 共享内存快照/恢复
2. 高级冲突自动解决
3. 共享内存持久化
4. 跨会话共享内存

### 集成计划
- 与任务系统集成
- 与知识库集成
- 与测试框架集成