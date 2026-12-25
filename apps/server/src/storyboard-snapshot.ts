/**
 * 提交视频任务时冻结首帧快照：后续重新生成/清空分镜图不会改变已入队任务或重试输入。
 * 无有效分镜图时不写占位值；真实可灵执行器会明确报缺首帧，不降级为文生视频。
 */
export function withStoryboardSnapshot(
  params: Record<string, unknown>,
  storyboardUrl: unknown,
): Record<string, unknown> {
  if (typeof storyboardUrl === 'string' && storyboardUrl.trim() !== '') {
    return { ...params, storyboardUrl };
  }
  return { ...params };
}
