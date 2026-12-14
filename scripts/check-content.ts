// 기획 콘텐츠(content/*.json)를 서버 없이 검사한다. 서버 시작 시 검사와 같다.
// 사용: npm run content:check [폴더]   (기본: 설정의 contentDir = 저장소 content/)
import { config } from '../src/config/index.js';
import { ContentError, loadContent } from '../src/content/store.js';

const dir = process.argv[2] ?? config.contentDir;
try {
  const loaded = await loadContent(dir);
  console.log(`[content:check] 문제 없음: ${loaded.size}개`, loaded.summary());
  if (loaded.warnings.length > 0) {
    console.warn([`[content:check] 경고 ${loaded.warnings.length}건 (시작은 막지 않음)`, ...loaded.warnings.map((w) => `- ${w}`)].join('\n'));
  }
} catch (err) {
  console.error(err instanceof ContentError ? err.message : err);
  process.exit(1);
}
