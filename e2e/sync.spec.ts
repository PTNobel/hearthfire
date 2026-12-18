import AxeBuilder from '@axe-core/playwright';
import { test, expect, chromium } from '@playwright/test';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {} from './fixture';

const id = 'hearthfire-test-session';
let env: RulesTestEnvironment;
test.beforeAll(async () => {
  const rules = readFileSync('firestore.rules', 'utf8').replace('return false; // HEARTHFIRE_SESSION_ID', `return id == '${id}';`);
  env = await initializeTestEnvironment({ projectId: 'demo-hearthfire', firestore: { host: '127.0.0.1', port: 8085, rules } });
});
test.beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'games', id), {
      name: 'Test game', createdAt: 0,
      characters: [{ id: 'pc-a', name: 'Character A', playbook: 'heavy', level: 1, data: { inventoryOtherThings: 'Original' } }],
      steading: { residents: [{ id: 'npc-a', name: 'NPC A', occupation: 'Farmer' }, { id: 'npc-b', name: 'NPC B', occupation: 'Smith' }] },
    });
  });
});
test.afterAll(async () => { await env.cleanup(); });

for (const theme of ['light', 'dark'] as const) {
  test(`accessibility on the home and game pages in ${theme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
    for (const route of ['/', '/game', '/game/heavy', '/game/gm', '/game/steading', '/game/inventory', '/missing']) {
      await page.goto(route);
      await expect(page.locator('main#main-content')).toBeVisible();
      if (['/game/heavy', '/game/gm', '/game/steading'].includes(route)) {
        await expect(page.getByRole('toolbar', { name: 'Formatting' }).first()).toBeVisible();
      }
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect.soft(violations.map((v) => [v.id, v.nodes.map((n) => n.target)]), route).toEqual([]);
    }
  });
}

test('keyboard navigation focuses the next loaded playbook', async ({ page }) => {
  await page.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
  await page.goto('/game');
  const character = page.locator('a[href="/game/heavy"]').first();
  await character.focus();
  await character.press('Enter');
  await expect(page).toHaveURL(/\/game\/heavy(?:#.*)?$/);
  await expect(page.locator('main#main-content')).toBeFocused();
});

test('latest offline typing survives a complete browser restart and syncs once reconnected', async ({ browserName }, testInfo) => {
  test.skip(browserName !== 'chromium', 'Persistent-profile recovery runs in Chromium.');
  const profile = mkdtempSync(join(tmpdir(), 'hearthfire-sync-'));
  const launchOptions = testInfo.project.use.launchOptions;
  let context = await chromium.launchPersistentContext(profile, { ...launchOptions, headless: true });
  let offline = false;
  const blockBackend = async () => {
    await context.route('http://127.0.0.1:8085/**', (route) => offline ? route.abort() : route.continue());
  };
  try {
    await blockBackend();
    let page = await context.newPage();
    await page.goto('http://127.0.0.1:4175/');
    await page.evaluate((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
    await page.goto('http://127.0.0.1:4175/game/heavy#inventory');
    const other = page.getByLabel('Other things', { exact: true });
    // The first visit also builds Vite's lazy playbook chunks on cold CI hosts.
    await expect(other).toHaveValue('Original', { timeout: 15_000 });
    offline = true;
    await page.evaluate(() => window.hearthfireQA.offline());
    await other.fill('First draft');
    await other.fill('Latest offline draft');
    await page.getByRole('textbox', { name: 'Notes', exact: true }).fill('Latest offline notes');
    await expect.poll(() => page.evaluate(async () => JSON.stringify(await window.hearthfireQA.queue()))).toContain('Latest offline draft');
    await expect.poll(() => page.evaluate(async () => JSON.stringify(await window.hearthfireQA.queue()))).toContain('Latest offline notes');
    await testInfo.attach('before-restart', { body: JSON.stringify(await page.evaluate(async () => ({ queue: await window.hearthfireQA.queue(), state: window.hearthfireQA.state() })), null, 2), contentType: 'application/json' });
    await context.close();
    context = await chromium.launchPersistentContext(profile, { ...launchOptions, headless: true });
    await blockBackend();
    page = await context.newPage();
    await page.goto('http://127.0.0.1:4175/game/heavy#inventory');
    await expect.poll(() => page.evaluate(() => window.hearthfireQA.state().loading)).toBe(false);
    await testInfo.attach('after-restart', { body: JSON.stringify(await page.evaluate(async () => ({ queue: await window.hearthfireQA.queue(), state: window.hearthfireQA.state() })), null, 2), contentType: 'application/json' });
    await expect(page.getByLabel('Other things', { exact: true })).toHaveValue('Latest offline draft');
    await expect(page.getByRole('textbox', { name: 'Notes', exact: true })).toHaveText('Latest offline notes');
    offline = false;
    await page.evaluate(() => window.hearthfireQA.online());
    await expect.poll(async () => {
      const snap = await getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id));
      return snap.data()?.characters[0].data.inventoryOtherThings;
    }).toBe('Latest offline draft');
    await expect.poll(async () => (await getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id))).data()?.notes?.['pc-a']).toContain('Latest offline notes');
    await expect.poll(() => page.evaluate(async () => (await window.hearthfireQA.queue()).error ?? 'clear')).toBe('clear');
    await expect(page.getByRole('button', { name: 'Save status: Saved', exact: true })).toBeVisible();
  } finally { await context.close(); rmSync(profile, { recursive: true, force: true }); }
});

test('Burn Brightly deducts XP and updates the original shared roll', async ({ page }) => {
  await page.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
  await page.goto('/game/heavy#pc-playbook');
  const skip = page.getByRole('link', { name: 'Skip to main content' });
  await skip.focus();
  await skip.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await expect(page).toHaveURL(/#pc-playbook$/);

  const xp = page.getByLabel('XP', { exact: true });
  await xp.fill('8');
  await xp.blur();
  await page.getByRole('button', { name: 'Basic Moves' }).click();
  await page.getByRole('button', { name: 'Roll +STR', exact: true }).first().click();
  const stored = async () => (await getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id))).data()!;
  await expect.poll(async () => (await stored()).diceRolls?.length).toBe(1);
  const [original] = (await stored()).diceRolls;
  await page.getByRole('button', { name: /Burn Brightly/ }).dblclick();
  await expect(xp).toHaveValue('6');
  const saved = await stored();
  expect(saved.characters[0].data.statXp).toBe('6');
  expect(saved.diceRolls).toEqual([expect.objectContaining({
    id: original.id, total: original.total + 1, mod: original.mod + 1, burned: true,
  })]);
});

test('independent NPC forms merge and a stale form does not restore another deleted NPC', async ({ browser }) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  try {
    for (const context of [a, b]) await context.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
    const first = await a.newPage();
    const second = await b.newPage();
    for (const page of [first, second]) await page.goto('http://127.0.0.1:4175/game/steading#npcs');
    await first.getByRole('button', { name: 'Edit NPC A', exact: true }).click();
    await second.getByRole('button', { name: 'Edit NPC B', exact: true }).click();
    await first.getByRole('dialog').getByLabel('Occupation', { exact: true }).fill('Edited A');
    await second.getByRole('dialog').getByLabel('Occupation', { exact: true }).fill('Edited B');
    await Promise.all([
      first.getByRole('button', { name: 'Save NPC', exact: true }).click(),
      second.getByRole('button', { name: 'Save NPC', exact: true }).click(),
    ]);
    await expect(first.getByRole('button', { name: 'Save status: Saved', exact: true })).toBeVisible();
    await expect(second.getByRole('button', { name: 'Save status: Saved', exact: true })).toBeVisible();
    const stored = () => getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id));
    expect((await stored()).data()?.steading.residents.map((npc: { occupation: string }) => npc.occupation)).toEqual(['Edited A', 'Edited B']);
    await second.getByRole('button', { name: 'Edit NPC B', exact: true }).click();
    await first.getByRole('button', { name: 'Remove NPC A', exact: true }).click();
    await expect.poll(async () => (await stored()).data()?.steading.residents.length).toBe(1);
    await second.getByRole('dialog').getByLabel('Occupation', { exact: true }).fill('Another edit');
    await second.getByRole('button', { name: 'Save NPC', exact: true }).click();
    await expect.poll(async () => (await stored()).data()?.steading.residents[0].occupation).toBe('Another edit');
    expect((await stored()).data()?.steading.residents).toHaveLength(1);
  } finally { await a.close(); await b.close(); }
});

test('Undo restores a linked NPC with its relationships and leaves other removals alone', async ({ page }) => {
  const npc = { id: 'linked', name: 'Mara', notes: 'Scout', relationships: [
    { id: 'r1', type: 'trusts', targetKind: 'resident', targetId: 'npc-a' },
  ] };
  await env.withSecurityRulesDisabled(async (ctx) => {
    const ref = doc(ctx.firestore(), 'games', id);
    const game = (await getDoc(ref)).data()!;
    await setDoc(ref, { ...game, steading: { residents: [...game.steading.residents, npc] }, characters: [
      { id: 'pc-m', name: 'Captain', playbook: 'marshal', level: 1, data: {
        playbookFeatures: { crewNpcLinks: { '0': npc.id }, followers: [{ id: 'f1', npcId: npc.id }] },
      } },
    ] });
  });
  await page.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
  await page.goto('/game/steading#npcs');
  await page.getByRole('button', { name: 'Remove NPC B', exact: true }).click();
  await page.getByRole('button', { name: 'Remove Mara', exact: true }).click();
  const stored = async () => (await getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id))).data()!;
  await expect.poll(async () => (await stored()).steading.residents.length).toBe(1);
  await page.getByRole('region', { name: 'Notifications' }).getByRole('button', { name: 'Undo Removed Mara', exact: true }).click();
  await expect.poll(async () => (await stored()).steading.residents.map((n: { id: string }) => n.id)).toEqual(['npc-a', npc.id]);
  const game = await stored();
  expect(game.steading.residents[1]).toEqual(npc);
  expect(game.characters[0].data.playbookFeatures).toMatchObject({ crewNpcLinks: { '0': npc.id }, followers: [{ npcId: npc.id }] });
});

test('seasonal notes persist independently and Undo restores only the selected starting item', async ({ page }) => {
  await page.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
  await page.goto('/game/steading');
  await page.getByLabel('Spring notes').fill('Mill generates surplus');
  await page.getByLabel('Winter notes').fill('Orchard stores');
  await page.getByLabel('Winter notes').blur();
  await page.getByRole('button', { name: 'Remove Village militia', exact: true }).click();
  await page.getByRole('button', { name: 'Remove 3 watchtowers', exact: true }).click();
  await page.getByRole('button', { name: 'Undo Removed Village militia', exact: true }).click();
  const steading = async () => (await getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id))).data()?.steading;
  await expect.poll(steading).toMatchObject({ springNotes: 'Mill generates surplus', winterNotes: 'Orchard stores', removedFixedItems: ['3 watchtowers'] });
  expect(await steading()).not.toHaveProperty('restoredFixedItems');
  await page.reload();
  await expect(page.getByLabel('Winter notes')).toHaveValue('Orchard stores');
  await expect(page.getByRole('button', { name: 'Remove Village militia', exact: true })).toBeVisible();
});

test('competing edits retain both versions and require an explicit resolution', async ({ browser }, testInfo) => {
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  try {
    for (const context of contexts) await context.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
    const [a, b] = await Promise.all(contexts.map((context) => context.newPage()));
    for (const page of [a, b]) {
      await page.goto('http://127.0.0.1:4175/game/steading#npcs');
      await page.getByRole('button', { name: 'Edit NPC A', exact: true }).click();
    }
    await a.getByRole('dialog').getByLabel('Occupation', { exact: true }).fill('Version A');
    await b.getByRole('dialog').getByLabel('Occupation', { exact: true }).fill('Version B');
    await a.getByRole('button', { name: 'Save NPC', exact: true }).click();
    await expect(a.getByRole('button', { name: 'Save status: Saved', exact: true })).toBeVisible();
    await b.getByRole('button', { name: 'Save NPC', exact: true }).click();
    await b.getByRole('button', { name: 'Save status: Needs review', exact: true }).click();
    await expect(b.getByLabel('Shared version', { exact: true })).toHaveValue('Version A');
    await expect(b.getByLabel('Your version', { exact: true })).toHaveValue('Version B');
    for (const width of [390, 320]) {
      await b.setViewportSize({ width, height: 844 });
      const dialog = b.getByRole('dialog');
      await expect(dialog).toBeVisible();
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await b.screenshot({ path: testInfo.outputPath(`conflict-${width}.png`) });
    }
    await b.keyboard.press('Escape');
    await expect(b.getByRole('dialog')).not.toBeVisible();
    await expect(b.getByRole('button', { name: 'Save status: Needs review', exact: true })).toBeFocused();
    await b.getByRole('button', { name: 'Save status: Needs review', exact: true }).click();
    await b.getByRole('button', { name: 'Apply my changes', exact: true }).click();
    await expect.poll(async () => (await getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id))).data()?.steading.residents[0].occupation).toBe('Version B');
  } finally { await Promise.all(contexts.map((context) => context.close())); }
});

test('a form survives reload and editing a deleted NPC stays recoverable', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:4175' });
  try {
    await context.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
    const page = await context.newPage();
    await page.goto('/game/steading#npcs');
    await page.getByRole('button', { name: 'Edit NPC A', exact: true }).click();
    await page.getByRole('dialog').getByLabel('Occupation', { exact: true }).fill('Recover this form');
    await expect(page.getByRole('button', { name: 'Save NPC', exact: true })).toBeEnabled();
    await page.reload();
    await page.getByRole('button', { name: 'Edit NPC A', exact: true }).click();
    await page.getByRole('button', { name: 'Restore draft: NPC A', exact: true }).click();
    await expect(page.getByRole('dialog').getByLabel('Occupation', { exact: true })).toHaveValue('Recover this form');
    await env.withSecurityRulesDisabled(async (ctx) => {
      const ref = doc(ctx.firestore(), 'games', id);
      const game = (await getDoc(ref)).data()!;
      await setDoc(ref, { ...game, steading: { ...game.steading, residents: game.steading.residents.filter((npc: { id: string }) => npc.id !== 'npc-a') } });
    });
    await expect.poll(() => page.evaluate(() => window.hearthfireQA.state().game?.steading?.residents?.length)).toBe(1);
    await page.getByRole('button', { name: 'Save NPC', exact: true }).click();
    await page.getByRole('button', { name: 'Save status: Needs review', exact: true }).click();
    await expect(page.getByLabel('Your version', { exact: true })).toHaveValue('Recover this form');
    await expect(page.getByRole('button', { name: 'Apply my changes', exact: true })).toBeDisabled();
    expect((await getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id))).data()?.steading.residents).toHaveLength(1);
  } finally { await context.close(); }
});

test('same-browser tabs share remembered access and durable changes', async ({ context }) => {
  await context.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
  const first = await context.newPage();
  await first.goto('/game/heavy#inventory');
  const second = await context.newPage();
  await second.goto('/game/heavy#inventory');
  await first.getByLabel('Other things', { exact: true }).fill('Shared between tabs');
  await expect(second.getByLabel('Other things', { exact: true })).toHaveValue('Shared between tabs');
  await expect.poll(async () => (await getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id))).data()?.characters[0].data.inventoryOtherThings).toBe('Shared between tabs');
  await first.goto('/');
  await first.getByRole('button', { name: 'Forget this device', exact: true }).click();
  await expect(second).toHaveURL('http://127.0.0.1:4175/');
});

test('the stored light theme applies on a direct Home reload', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('hearthfire-color-scheme', 'light'));
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('shared inventory edits synchronize with character, follower and crew sheets', async ({ context }) => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const ref = doc(ctx.firestore(), 'games', id);
    const game = (await getDoc(ref)).data()!;
    await setDoc(ref, { ...game, characters: [
      { ...game.characters[0], data: { inserts: ['Followers'], inventoryChecked: { rope: true },
        playbookFeatures: { followers: [{ id: 'f-1', name: 'Mara', hp: '4', gear: [{ checked: true, text: 'Lantern', weight: 1 }] }] } } },
      { id: 'pc-b', name: 'The Marshal', playbook: 'marshal', level: 1,
        data: { playbookFeatures: { crewCustomItems: [{ checked: true, text: 'Tent' }], crewHp: '6' } } },
    ] });
  });
  await context.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
  const shared = await context.newPage();
  const sheet = await context.newPage();
  await shared.goto('/game/inventory');
  await sheet.goto('/game/heavy#inventory');
  const character = shared.getByRole('region', { name: 'Character A', exact: true });
  await character.getByRole('button', { name: 'Edit Character A’s inventory', exact: true }).click();
  await character.getByRole('checkbox', { name: /Rope/ }).press('Space');
  await expect(sheet.getByRole('checkbox', { name: /Rope/ })).not.toBeChecked();
  await sheet.getByRole('checkbox', { name: 'Waterskin', exact: true }).press('Space');
  await sheet.getByRole('button', { name: 'More Waterskin' }).click();
  await expect(character.getByRole('listitem').filter({ hasText: 'Waterskin ×2' })).toBeVisible();
  await sheet.getByRole('checkbox', { name: /Whisky/ }).press('Space');
  await sheet.getByRole('group', { name: 'Whisky', exact: true }).getByRole('button', { name: 'Use 1' }).click();
  await expect(character.getByRole('listitem').filter({ hasText: '1 of 2 uses left' })).toBeVisible();
  await sheet.getByRole('checkbox', { name: 'Waterskin', exact: true }).press('Space');
  await sheet.getByRole('checkbox', { name: 'Waterskin', exact: true }).press('Space');
  await expect(character.getByRole('listitem').filter({ hasText: /^Waterskin$/ })).toBeVisible();
  await sheet.getByLabel('Other things', { exact: true }).fill('Pack animal at the bridge');
  await sheet.getByLabel('Other things', { exact: true }).blur();
  await expect(character.getByRole('paragraph').filter({ hasText: /^Pack animal at the bridge$/ })).toBeVisible();
  await shared.getByLabel('Mara’s gear 1 name', { exact: true }).fill('Oil lantern');
  await shared.getByLabel('Mara’s gear 1 name', { exact: true }).blur();
  await sheet.goto('/game/heavy#Followers');
  await expect(sheet.getByLabel('Follower 1 gear 1 name', { exact: true })).toHaveValue('Oil lantern');
  await shared.getByLabel('Crew custom gear 1 name', { exact: true }).fill('Large tent');
  await shared.getByLabel('Crew custom gear 1 name', { exact: true }).blur();
  await sheet.goto('/game/marshal#crew');
  await expect(sheet.getByLabel('Custom inventory item 1 name', { exact: true })).toHaveValue('Large tent');
  await sheet.getByLabel('Custom inventory item 1 name', { exact: true }).fill('Blue tent');
  await sheet.getByLabel('Custom inventory item 1 name', { exact: true }).blur();
  await expect(shared.getByLabel('Crew custom gear 1 name', { exact: true })).toHaveValue('Blue tent');
  const stored = () => getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id));
  await expect.poll(async () => (await stored()).data()?.characters[1].data.playbookFeatures.crewCustomItems[0].text).toBe('Blue tent');
  const data = (await stored()).data()!;
  expect(data.characters[0].data.playbookFeatures.followers[0].hp).toBe('4');
  expect(data.characters[1].data.playbookFeatures.crewHp).toBe('6');
  expect(data.sharedInventory).toBeUndefined();
  await shared.reload();
  await expect(shared.getByLabel('Mara’s gear 1 name', { exact: true })).toHaveValue('Oil lantern');
  await expect(shared.getByLabel('Crew custom gear 1 name', { exact: true })).toHaveValue('Blue tent');
});

test('followers share an existing NPC profile and removal preserves the NPC', async ({ context }) => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const ref = doc(ctx.firestore(), 'games', id);
    const game = (await getDoc(ref)).data()!;
    await setDoc(ref, { ...game, characters: [{ ...game.characters[0], data: { inserts: ['Followers'] } }] });
  });
  await context.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
  const sheet = await context.newPage();
  const steading = await context.newPage();
  await sheet.goto('/game/heavy#Followers');
  await steading.goto('/game/steading#npcs');
  await sheet.getByRole('combobox', { name: 'Add existing NPC as follower', exact: true }).selectOption('npc-a');
  const name = sheet.getByLabel('Follower 1 name', { exact: true });
  await expect(name).toHaveValue('NPC A');
  await sheet.getByLabel('Follower 1 current HP', { exact: true }).fill('4');
  await sheet.getByLabel('Follower 1 current HP', { exact: true }).blur();
  await sheet.getByRole('button', { name: 'Edit NPC', exact: true }).click();
  const form = sheet.getByRole('dialog');
  await form.getByLabel('Notes', { exact: true }).fill('Carries a lantern.');
  await form.getByRole('button', { name: 'Save NPC', exact: true }).click();
  await expect(steading.getByText('Carries a lantern.', { exact: true })).toBeVisible();
  await steading.getByRole('button', { name: 'Edit NPC A', exact: true }).click();
  await steading.getByRole('dialog').getByLabel(/^Name/).fill('Alda');
  await steading.getByRole('button', { name: 'Save NPC', exact: true }).click();
  await expect(name).toHaveValue('Alda');
  await expect(sheet.getByLabel('Follower 1 current HP', { exact: true })).toHaveValue('4');
  await sheet.getByRole('button', { name: 'Remove Alda', exact: true }).click();
  await sheet.getByRole('dialog').getByRole('button', { name: 'Remove follower', exact: true }).click();
  const stored = () => getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id));
  await expect.poll(async () => (await stored()).data()?.characters[0].data.playbookFeatures.followers).toEqual([]);
  expect((await stored()).data()?.steading.residents).toHaveLength(2);
  await expect(steading.getByRole('button', { name: 'Edit Alda', exact: true })).toBeVisible();
});

test('notes can be edited again after the previous hold releases', async ({ page }) => {
  await page.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
  await page.goto('/game/heavy#inventory');
  const notes = page.getByRole('textbox', { name: 'Notes', exact: true });
  await notes.fill('First editing session');
  const stored = () => getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id));
  await expect.poll(async () => (await stored()).data()?.notes?.['pc-a']).toContain('First editing session');
  await expect.poll(async () => (await stored()).data()?.notesLocks?.['pc-a'], { timeout: 15_000 }).toBeNull();
  await notes.fill('Next editing session');
  await expect.poll(async () => (await stored()).data()?.notes?.['pc-a']).toContain('Next editing session');
  await expect(page.getByRole('button', { name: 'Save status: Needs review', exact: true })).not.toBeVisible();
});

test('NPC relationships appear on both cards and can be filtered from either end', async ({ page }, testInfo) => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const ref = doc(ctx.firestore(), 'games', id);
    const game = (await getDoc(ref)).data()!;
    await setDoc(ref, { ...game, steading: {
      residents: [
        { id: 'npc-a', name: 'Alda', relationships: [{ id: 'a-b', type: 'mother', targetId: 'npc-b', targetKind: 'neighbor' }] },
        { id: 'npc-c', name: 'Cora' },
      ],
      neighbors: [{ id: 'npc-b', name: 'Bram' }],
    } });
  });
  await page.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
  await page.goto('/game/steading#npcs');
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of ['Alda', 'Bram']) {
      const card = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: `Edit ${name}`, exact: true }) });
      await expect(card.getByText('Alda → Bram: mother', { exact: true })).toBeVisible();
      expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`relationship-cards-${width}.png`), fullPage: true });
  }
  const filter = page.getByRole('combobox', { name: 'Filter NPCs by relationship' });
  await filter.selectOption('npc-a');
  await expect(page.getByRole('button', { name: 'Edit Bram', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Alda', exact: true })).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Cora', exact: true })).not.toBeVisible();
  await filter.selectOption('npc-b');
  await expect(page.getByRole('button', { name: 'Edit Alda', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Bram', exact: true })).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Cora', exact: true })).not.toBeVisible();
});

test('converted Crew members share traits, descriptions, and relationships with Steading across tabs', async ({ context }, testInfo) => {
  const crewTrait = 'Keeps a careful record of everyone who returns from the Wood';
  await env.withSecurityRulesDisabled(async (ctx) => {
    const ref = doc(ctx.firestore(), 'games', id);
    const game = (await getDoc(ref)).data()!;
    await setDoc(ref, { ...game, characters: [{
      id: 'pc-a', name: 'The Marshal', playbook: 'marshal', level: 1,
      data: { playbookFeatures: { crewIndividuals: [{ name: 'Mara', tag: 'brave', traits: crewTrait }] } },
    }] });
  });
  await context.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
  const crew = await context.newPage();
  const steading = await context.newPage();
  await crew.goto('/game/marshal#crew');
  await steading.goto('/game/steading#npcs');
  await crew.getByRole('button', { name: 'Create Steading NPC from individual 1', exact: true }).click();
  const form = crew.getByRole('dialog');
  await expect(form.getByLabel('Tag', { exact: true })).toHaveValue('brave');
  await expect(form.getByRole('button', { name: 'Remove trait: brave', exact: true })).toHaveCount(0);
  await expect(form.getByRole('button', { name: `Remove trait: ${crewTrait}`, exact: true })).toBeVisible();
  await form.getByLabel('Pronouns', { exact: true }).fill('she/her');
  await form.getByLabel('Notes', { exact: true }).fill('Wears a green cloak.');
  await form.getByRole('button', { name: 'Add relationship', exact: true }).click();
  await form.getByLabel('Relationship 1 type', { exact: true }).fill('trusts');
  await form.getByLabel('Relationship 1 linked character', { exact: true }).selectOption('resident::npc-a');
  await form.getByRole('button', { name: 'Save NPC', exact: true }).click();
  await expect(form).not.toBeVisible();
  const crewCard = crew.getByRole('group', { name: 'Crew individual 1', exact: true });
  const npcCard = steading.getByRole('listitem').filter({ has: steading.getByRole('button', { name: 'Edit Mara', exact: true }) });
  for (const card of [crewCard, npcCard]) {
    for (const text of ['Tag: brave', crewTrait, 'she/her', 'Soldier', 'Wears a green cloak.', 'Mara → NPC A: trusts']) {
      await expect(card.getByRole('group', { name: 'NPC profile', exact: true }).getByText(text, { exact: true })).toBeVisible();
    }
  }
  await steading.getByRole('button', { name: 'Edit Mara', exact: true }).click();
  await steading.getByRole('dialog').getByLabel('Tag', { exact: true }).fill('sharp-eyed');
  await steading.getByRole('dialog').getByLabel('Notes', { exact: true }).fill('The cloak is now blue.');
  await steading.getByRole('dialog').getByRole('combobox', { name: 'Traits', exact: true }).fill('cautious');
  await steading.getByRole('dialog').getByRole('combobox', { name: 'Traits', exact: true }).press('Enter');
  await steading.getByRole('button', { name: 'Save NPC', exact: true }).click();
  await expect(crewCard.getByText('The cloak is now blue.', { exact: true })).toBeVisible();
  await expect(crewCard.getByText('cautious', { exact: true })).toBeVisible();
  await expect(crewCard.getByText('Tag: sharp-eyed', { exact: true })).toBeVisible();
  await crewCard.getByRole('button', { name: 'Edit Steading NPC for individual 1', exact: true }).click();
  await form.getByLabel('Tag', { exact: true }).fill('rookie');
  await form.getByLabel('Occupation', { exact: true }).fill('Scout');
  await form.getByLabel('Notes', { exact: true }).fill('Watches the northern road.');
  await form.getByRole('button', { name: 'Save NPC', exact: true }).click();
  await expect(npcCard.getByText('Scout', { exact: true })).toBeVisible();
  await expect(npcCard.getByText('Watches the northern road.', { exact: true })).toBeVisible();
  const storedGame = () => getDoc(doc(env.unauthenticatedContext().firestore(), 'games', id));
  await expect.poll(async () => (await storedGame()).data()?.steading.residents
    .find((entry: { name: string }) => entry.name === 'Mara')?.notes).toBe('Watches the northern road.');
  await crew.bringToFront();
  await crew.reload();
  // Reloading rebuilds the lazy playbook; wait for the app before checking data.
  await expect(crewCard).toBeVisible({ timeout: 15_000 });
  await expect(crewCard.getByText('Watches the northern road.', { exact: true })).toBeVisible();
  const stored = (await storedGame()).data()!;
  const npc = stored.steading.residents.find((entry: { name: string }) => entry.name === 'Mara');
  expect(stored.steading.residents).toHaveLength(3);
  expect(stored.characters[0].data.playbookFeatures.crewNpcLinks['0']).toBe(npc.id);
  expect(npc.tag).toBe('rookie');
  expect(npc.traits).toEqual([crewTrait, 'cautious']);
  await expect(crewCard.getByText('Tag: rookie', { exact: true })).toBeVisible();
  await expect(npcCard.getByText('Tag: rookie', { exact: true })).toBeVisible();
  for (const width of [1280, 320]) {
    await crew.setViewportSize({ width, height: 900 });
    await crewCard.scrollIntoViewIfNeeded();
    expect(await crewCard.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await crew.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await crewCard.screenshot({ path: testInfo.outputPath(`crew-npc-${width}.png`) });
  }
});

test('section arrangements persist for this browser and reset to book order', async ({ page, browser }) => {
  const visit = async (sheet: typeof page) => {
    await sheet.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
    await sheet.goto('/game/heavy');
  };
  const headings = (sheet: typeof page) => sheet.getByRole('heading', { level: 3, name: /^(Stats|Background)\b/ });
  await visit(page);
  await expect(headings(page)).toHaveText([/^Stats/, /^Background/]);
  await page.getByRole('button', { name: 'Arrange sections' }).click();
  await page.getByRole('button', { name: 'Move Background up' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Move Background down' })).toBeFocused();
  await expect(headings(page)).toHaveText([/^Background/, /^Stats/]);

  await page.getByRole('tab', { name: 'Inventory' }).click();
  await page.getByRole('button', { name: 'Move Prosperity up' }).click();
  await page.getByRole('button', { name: 'Done arranging' }).click();
  await page.reload();
  const gear = page.getByRole('heading', { level: 3, name: /^(Small items|Prosperity)\b/ });
  await expect(gear).toHaveText([/^Prosperity/, /^Small items/]);
  await page.getByRole('tab', { name: 'PC Playbook' }).click();
  await expect(headings(page)).toHaveText([/^Background/, /^Stats/]);

  const other = await browser.newPage();
  try {
    await visit(other);
    await expect(headings(other)).toHaveText([/^Stats/, /^Background/]);
  } finally { await other.close(); }

  await page.getByRole('button', { name: 'Arrange sections' }).click();
  await page.getByRole('button', { name: 'Reset layout' }).click();
  await expect(headings(page)).toHaveText([/^Stats/, /^Background/]);
  await page.getByRole('tab', { name: 'Inventory' }).click();
  await expect(gear).toHaveText([/^Small items/, /^Prosperity/]);
  await page.getByRole('tab', { name: 'Arcana' }).click();
  await expect(page.getByRole('button', { name: 'Done arranging' })).toBeHidden();
});

test('the transparent area above Dice lets clicks reach the right edge of move controls', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript((gameId) => localStorage.setItem('hearthfire:session-game-id', gameId), id);
  await page.goto('/game/heavy');
  const search = page.getByRole('searchbox', { name: 'Search known moves' });
  await expect(search).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const clickEdge = async (name: string) => {
    const button = search.locator('..').getByRole('button', { name, exact: true });
    await button.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const box = (await button.boundingBox())!;
    await page.mouse.click(box.x + box.width - 3, box.y + box.height / 2);
  };
  await clickEdge('Expand all');
  await expect(page.getByRole('button', { name: 'Basic Moves' })).toHaveAttribute('aria-expanded', 'true');
  await clickEdge('Collapse all');
  await expect(page.getByRole('button', { name: 'Basic Moves' })).toHaveAttribute('aria-expanded', 'false');
  await search.fill('Aid');
  await clickEdge('Clear');
  await expect(search).toHaveValue('');
  await page.locator('button[aria-controls="dice-roller-panel"]').click();
  await page.getByRole('button', { name: 'Close dice roller' }).click();
  await expect(page.locator('#dice-roller-panel')).toBeHidden();
});
