// CLI Agent 生命周期中间件管线（架构 #8）：
// 把模型前后钩子、工具前后拦截（费用守卫 / 重复调用拦截 / 缓存前缀审计 / 草稿声明校验）抽象为可组合中间件，
// 逐步替代将所有策略硬编码塞进 agent.js 单一主循环的紧耦合形态。

/**
 * 标准生命周期阶段：
 * - beforeModel(state): 模型调用前（如预算守卫、上下文裁剪、提示注入检查）；返回 { stop, reason } 可中止本轮
 * - afterModel(state, reply): 模型返回后（如空回复重推、重复检测）
 * - beforeTool(state, call): 工具执行前（如权限审计、参数归一化、防死循环拦截）；返回 { block, message } 可拒绝执行
 * - afterTool(state, call, result): 工具返回后（如结果截断、草稿记录、脱敏）
 * - onTurnEnd(state, summary): 本轮收尾（如声明核对、指标落盘）
 */
export class MiddlewarePipeline {
  constructor(middlewares = []) {
    this.middlewares = [];
    for (const mw of middlewares) this.use(mw);
  }

  use(mw) {
    if (!mw || typeof mw !== 'object') throw new TypeError('Middleware must be an object');
    this.middlewares.push(mw);
    return this;
  }

  async runBeforeModel(state) {
    for (const mw of this.middlewares) {
      if (typeof mw.beforeModel !== 'function') continue;
      const verdict = await mw.beforeModel(state);
      if (verdict && verdict.stop) return verdict;
    }
    return { stop: false };
  }

  async runAfterModel(state, reply) {
    let current = reply;
    for (const mw of this.middlewares) {
      if (typeof mw.afterModel !== 'function') continue;
      const next = await mw.afterModel(state, current);
      if (next !== undefined) current = next;
    }
    return current;
  }

  async runBeforeTool(state, call) {
    for (const mw of this.middlewares) {
      if (typeof mw.beforeTool !== 'function') continue;
      const verdict = await mw.beforeTool(state, call);
      if (verdict && verdict.block) return verdict;
    }
    return { block: false };
  }

  async runAfterTool(state, call, result) {
    let current = result;
    for (const mw of this.middlewares) {
      if (typeof mw.afterTool !== 'function') continue;
      const next = await mw.afterTool(state, call, current);
      if (next !== undefined) current = next;
    }
    return current;
  }

  async runOnTurnEnd(state, summary) {
    for (const mw of this.middlewares) {
      if (typeof mw.onTurnEnd !== 'function') continue;
      await mw.onTurnEnd(state, summary);
    }
  }
}

/** 内置中间件示例：工具调用最大轮数/费用预算守卫。 */
export function budgetGuardMiddleware({ maxRounds = 0, maxCost = null, costOf = null } = {}) {
  return {
    name: 'budget-guard',
    beforeModel(state) {
      if (maxRounds > 0 && state.round >= maxRounds) {
        return { stop: true, reason: 'max_rounds', message: `已达到最大轮数上限（${maxRounds}）` };
      }
      if (maxCost != null && typeof costOf === 'function') {
        const spent = Number(costOf(state.usage) || 0);
        if (spent + 1e-12 >= maxCost) {
          return { stop: true, reason: 'max_cost', message: `已达到费用上限 ¥${maxCost}` };
        }
      }
      return { stop: false };
    },
  };
}
