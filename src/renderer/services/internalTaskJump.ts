// 内部任务中心跳转请求中转：跳转事件 dispatch 时目标视图往往尚未挂载（App 刚切
// mainView，InternalTasksView 的监听器要等渲染后才注册，收不到本次事件）——App 常驻
// 监听把请求转存此单例，视图挂载时取走消费（一次性）；视图已挂载时其自身监听器直接
// 处理并顺带推进消费序号，防之后重挂视图时重复定位。
import type { InternalTaskSource } from '../types/internalTask';

export type InternalTaskJump =
  | { kind: 'open'; source: InternalTaskSource; taskKey: string; seq: number }
  | { kind: 'viewSession'; sessionId: string; seq: number };

/** 联合的分布式 Omit（Omit 直接套联合会塌缩成公共键，recordJump 入参丢判别字段） */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

let lastJump: InternalTaskJump | null = null;
let seq = 0;

export const recordJump = (jump: DistributiveOmit<InternalTaskJump, 'seq'>): void => {
  seq += 1;
  lastJump = { ...jump, seq } as InternalTaskJump;
};

/** 取走 consumedSeq 之后的最新跳转请求（无新请求返回 null） */
export const takeJump = (consumedSeq: number): InternalTaskJump | null =>
  lastJump && lastJump.seq > consumedSeq ? lastJump : null;
