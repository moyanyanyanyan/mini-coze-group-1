import { WebSearchExecutor } from './web-search.executor';
import { SafeWebPageClient } from './web-page.client';

it('关键词搜索返回真实链接，解码跳转并去重，拒绝私网结果', async () => {
  const target = 'https://example.com/source';
  const redirect = 'https://www.bing.com/ck/a?u=a1' + Buffer.from(target).toString('base64url');
  const fetch = jest.fn().mockResolvedValue({ body: `<ol id="b_results">
    <li class="b_algo"><h2><a href="${redirect}">原文标题</a></h2><div class="b_caption"><p>资料摘要</p></div></li>
    <li class="b_algo"><h2><a href="${target}">重复</a></h2></li>
    <li class="b_algo"><h2><a href="http://127.0.0.1/admin">私网</a></h2></li></ol>` });
  const tool = new WebSearchExecutor({ fetch } as unknown as SafeWebPageClient);
  expect(tool.definition.pluginId).toBe('plugin_web_reader');
  expect(await tool.execute({ query: '米提亚 性格' })).toMatchObject({ status: 'found', results: [{ title: '原文标题', url: target, snippet: '资料摘要' }] });
  expect(new URL(fetch.mock.calls[0][0]).searchParams.get('q')).toBe('米提亚 性格');
});

it('搜索服务异常或页面无法解析时不能伪装成未命中', async () => {
  const tool = new WebSearchExecutor({ fetch: jest.fn().mockResolvedValue({ body: '<title>维护中</title>' }) } as unknown as SafeWebPageClient);
  await expect(tool.execute({ query: '测试' })).rejects.toThrow('页面格式');
  await expect(tool.execute({ query: '' })).rejects.toThrow('关键词');
});
