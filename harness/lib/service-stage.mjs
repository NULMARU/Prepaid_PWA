// 1.0(I1): 앱·담당자 웹·문서·자동 검사가 함께 따르는 고정 값(harness/service-stage.json)을 하니스에서 읽는 한 곳.
//   설정을 마친 상태를 심는 고정 자료는 termsAgreedVer: TERMS_VER를 함께 심는다 — 없으면 약관 동의 창이 화면을 덮는다.
//   (CommonJS 하니스는 같은 json을 require('./service-stage.json')로 읽는다.)
import { readFileSync } from 'node:fs';
export const STAGE = JSON.parse(readFileSync(new URL('../service-stage.json', import.meta.url), 'utf8'));
export const TERMS_VER = STAGE.termsVer;
// 약관 동의 창(state.modal.type==='terms')이 떠 있으면 체크하고 [동의]를 누른다 — 새 기기 되찾기·옛 판(beta.65) 장부를 연 뒤처럼
//   이 기기에 동의한 판이 없을 때 한 번 뜨는 것이 정상이다. 떠 있지 않으면 아무것도 하지 않는다. 돌려주는 값: 눌렀는가.
export async function agreeTermsIfShown(page, timeout = 0) {
  if (timeout > 0) await page.waitForSelector('#termsAgreeBtn', { timeout }).catch(() => {});
  if (!(await page.locator('#termsAgreeBtn').count())) return false;
  await page.locator('#termsChk').check().catch(() => {});
  await page.locator('#termsAgreeBtn').click();
  await page.waitForSelector('#termsAgreeBtn', { state: 'detached', timeout: 5000 }).catch(() => {});
  return true;
}
