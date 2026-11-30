import { MultimodalClient, imageInput, VISUAL_EMBEDDING_MODEL } from './multimodal.client';
import { EmbeddingUnavailableError } from './embedding.client';

describe('MultimodalClient', () => {
  const originalEnv = { ...process.env };
  const vector = (value: number) => Array(512).fill(value);
  beforeEach(() => {
    process.env.MULTIMODAL_RETRIEVAL_ENABLED = 'true';
    process.env.MULTIMODAL_BASE_URL = 'https://models.example/v1';
    process.env.MULTIMODAL_API_KEY = 'test-key';
  });
  afterEach(() => { process.env = { ...originalEnv }; jest.restoreAllMocks(); });

  it('embeds actual image bytes and text in the same model, restoring response index order', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({ model: VISUAL_EMBEDDING_MODEL,
      data: [{ index: 1, embedding: vector(2) }, { index: 0, embedding: vector(1) }] }));
    const image = imageInput(Uint8Array.from([1, 2, 3]), 'image/png');
    await expect(new MultimodalClient().embed(['蓝色人物', image])).resolves.toEqual([vector(1), vector(2)]);
    const request = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
    expect(request.input).toEqual(['蓝色人物', { image: 'data:image/png;base64,AQID' }]);
    expect(request.dimensions).toBe(512);
  });

  it.each([
    [{ index: 0, embedding: Array(256).fill(1) }],
    [{ index: 0, embedding: Array(512).fill(0) }],
    [{ index: 1, embedding: Array(512).fill(1) }],
  ])('rejects unusable vector dimensions, zeros and indices', async (row) => {
    jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({ model: VISUAL_EMBEDDING_MODEL, data: [row] }));
    await expect(new MultimodalClient().embed(['test'])).rejects.toBeInstanceOf(EmbeddingUnavailableError);
  });

  it('reranks text and raw pictures together and rejects duplicate result indices', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValueOnce(Response.json({ results: [
      { index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.2 },
    ] })).mockResolvedValueOnce(Response.json({ results: [
      { index: 0, relevance_score: 0.9 }, { index: 0, relevance_score: 0.2 },
    ] }));
    const client = new MultimodalClient();
    const documents = ['说明中没有颜色', imageInput(Uint8Array.from([1]), 'image/png')];
    await expect(client.rerank('蓝色人物', documents)).resolves.toEqual([{ index: 1, score: 0.9 }, { index: 0, score: 0.2 }]);
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string).documents).toEqual(documents);
    await expect(client.rerank('蓝色人物', documents)).rejects.toBeInstanceOf(EmbeddingUnavailableError);
  });
});
