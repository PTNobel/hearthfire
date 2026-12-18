import { useRef, useCallback, useMemo, useInsertionEffect, useState, lazy, Suspense } from 'react';
import { ArrangeableColumn } from '@/components/playbook/ArrangeableColumn';
import { ArrangeContext, useSectionLayout } from '@/hooks/useSectionLayout';
import { useHashTabs } from '@/hooks/useHashTabs';
import type { ComponentType, ReactNode } from 'react';
import { useParams, Link } from 'react-router-dom';
import { requireSessionGameId } from '@/lib/sessionGame';
import { PageMeta } from '@/components/app/PageMeta/PageMeta';
import { canBurnBrightly } from '@/lib/burnBrightly';
import { getGameSync } from '@/lib/gameSync';
import { useToastOptional } from '@/components/app/Toast/ToastContext';
import { useGame } from '@/hooks/useGame';
import { useNotesActions } from '@/hooks/useNotesActions';
import { SharedNotes, type NotesActions } from '@/components/playbook/SharedNotes/SharedNotes';
import { PLAYBOOKS, DEFAULT_GAME_NAME, getPlaybook } from '@/lib/constants';
import { Heading, Button, ScrollToTop, Tabs, tabBadgeClass, Icon, Text, PlaybookColumns, Stack, Spinner } from '@/components/ui';
import { AddInsertModal } from './modals/AddInsertModal';
import { RemoveInsertModal } from './modals/RemoveInsertModal';
import { GameGuard } from '@/components/app/GameGuard/GameGuard';
import { PageLayout } from '@/components/app/PageLayout/PageLayout';
import { buildGameNav, type GameNav } from '@/components/app/PageHeader/gameNav';
import { Background, RadioSelect, Appearance, Stats, Moves, SpecialPossessions, Introductions, Inventory } from '@/components/character/sections';
// The Arcana tab pulls in ~2,850 lines of card data plus its panel UI. It's
// only ever shown when the user opens the Arcana tab, so lazy-load it to keep
// that weight out of the initial CharacterPlaybook bundle. Tabs already gates
// mounting on first activation, so the chunk is fetched exactly when needed.
const ArcanaTab = lazy(() =>
  import('@/components/character/sections/Arcana/ArcanaTab').then((m) => ({
    default: m.ArcanaTab,
  })),
);
import { BACKGROUND_OPTIONS, FOX_LIFE_OF_CRIME_BACKGROUND } from '@/lib/characterCreation/backgroundOptions';
import { INSTINCT_OPTIONS } from '@/lib/characterCreation/instinctOptions';
import { APPEARANCE_OPTIONS } from '@/lib/characterCreation/appearanceOptions';
import { PLACE_OF_ORIGIN_OPTIONS } from '@/lib/characterCreation/placeOfOriginOptions';
import { SPECIAL_POSSESSIONS_OPTIONS } from '@/lib/characterCreation/specialPossessionsOptions';
import { INTRODUCTIONS_OPTIONS } from '@/lib/characterCreation/introductionsOptions';
import { featurePatch, resolvePlaybookFeatures } from '@/lib/resolvePlaybookFeatures';
import { getMarkedInstinctOverride } from '@/lib/consequenceActions';
import { useAutoFollowers } from '@/hooks/useAutoFollowers';
import { useInsertTabs } from '@/hooks/useInsertTabs';
// User-addable inserts (Revenant, Ghost, …) live in one declarative registry — their ids,
// labels, lazy components and removal cleanup all come from there.
import { INSERT_TABS, getInsertTab } from '@/lib/insertTabs';
import { computeInvocationBadge } from '@/hooks/useInvocationBadge';
// Each playbook's panel + tab components are lazy-loaded so a character page
// only downloads the active playbook's chunk, not all nine. Lazy calls that
// import from the same per-playbook barrel share a single Rollup chunk, so e.g.
// BlessedSacredPouch and BlessedEarthMother land together in the blessed chunk.
const BlessedInitiatesOfDanu = lazy(() => import('@/components/character/playbooks/blessed').then((m) => ({ default: m.BlessedInitiatesOfDanu })));
const BlessedSacredPouch = lazy(() => import('@/components/character/playbooks/blessed').then((m) => ({ default: m.BlessedSacredPouch })));
const BlessedEarthMother = lazy(() => import('@/components/character/playbooks/blessed').then((m) => ({ default: m.BlessedEarthMother })));
const FoxTallTales = lazy(() => import('@/components/character/playbooks/fox').then((m) => ({ default: m.FoxTallTales })));
const HeavyViolence = lazy(() => import('@/components/character/playbooks/heavy').then((m) => ({ default: m.HeavyViolence })));
const JudgeChronicle = lazy(() => import('@/components/character/playbooks/judge').then((m) => ({ default: m.JudgeChronicle })));
const JudgeLawkeeper = lazy(() => import('@/components/character/playbooks/judge').then((m) => ({ default: m.JudgeLawkeeper })));
const LightbearerPraiseTheDay = lazy(() => import('@/components/character/playbooks/lightbearer').then((m) => ({ default: m.LightbearerPraiseTheDay })));
const LightbearerInvocations = lazy(() => import('@/components/character/playbooks/lightbearer').then((m) => ({ default: m.LightbearerInvocations })));
const MarshalWarStories = lazy(() => import('@/components/character/playbooks/marshal').then((m) => ({ default: m.MarshalWarStories })));
const MarshalCrew = lazy(() => import('@/components/character/playbooks/marshal').then((m) => ({ default: m.MarshalCrew })));
const RangerSomethingWicked = lazy(() => import('@/components/character/playbooks/ranger').then((m) => ({ default: m.RangerSomethingWicked })));
const RangerAnimalCompanion = lazy(() => import('@/components/character/playbooks/ranger').then((m) => ({ default: m.RangerAnimalCompanion })));
const SeekerCollection = lazy(() => import('@/components/character/playbooks/seeker').then((m) => ({ default: m.SeekerCollection })));
const WouldBeHeroFearAnger = lazy(() => import('@/components/character/playbooks/would-be-hero').then((m) => ({ default: m.WouldBeHeroFearAnger })));
import type { Character, CharacterData, GameSession, LoggedRoll, NotesLock, PlaybookType, PlaybookFeatures, SteadingNPC } from '@/types';
import type { RollReport } from '@/components/character/Move/RollAffordance';
import type { FollowerNpcs } from '@/components/character/playbooks/followers/followerNpcs';
import { CharacterRollContext } from '@/components/character/Move/CharacterRollContext';
import styles from './CharacterPlaybook.module.css';

type PlaybookSectionComponent = ComponentType<{ data: CharacterData | undefined; onSave: (data: Partial<CharacterData>, base?: Partial<CharacterData>) => Promise<void> }>;
type PlaybookSectionEntry = { key: string; label: string; Component: PlaybookSectionComponent };

const PLAYBOOK_SECTIONS: Partial<Record<PlaybookType, PlaybookSectionEntry[]>> = {
  blessed: [
    { key: 'sacred-pouch', label: 'Sacred Pouch', Component: BlessedSacredPouch },
    { key: 'earth-mother', label: 'The Earth Mother', Component: BlessedEarthMother },
  ],
  fox: [{ key: 'tall-tales', label: 'Tall Tales', Component: FoxTallTales }],
  heavy: [{ key: 'violence', label: 'A History of Violence', Component: HeavyViolence }],
  judge: [
    { key: 'chronicle', label: 'The Chronicle', Component: JudgeChronicle },
    { key: 'lawkeeper', label: 'The Lawkeeper', Component: JudgeLawkeeper },
  ],
  lightbearer: [{ key: 'praise-the-day', label: 'Praise the Day', Component: LightbearerPraiseTheDay }],
  marshal: [{ key: 'war-stories', label: 'War Stories', Component: MarshalWarStories }],
  ranger: [{ key: 'something-wicked', label: 'Something Wicked This Way Comes', Component: RangerSomethingWicked }],
  seeker: [{ key: 'collection', label: 'Collection', Component: SeekerCollection }],
  'would-be-hero': [{ key: 'fear-anger', label: 'Fear & Anger', Component: WouldBeHeroFearAnger }],
};

const WOULD_BE_HERO_SCORE_INSTRUCTION = 'Assign these scores: 1, 0, 0, 0, 0, -1. When a debility is marked, you roll with disadvantage.';

const getCharacterLevel = (character: Character): number => {
  const parsed = parseInt(character.data?.statLevel ?? '', 10);
  return isNaN(parsed) ? character.level : parsed;
};

const INSERT_INSTINCT_KEYS: { feature: keyof PlaybookFeatures; label: string }[] = [
  { feature: 'revenantInstinct', label: 'Revenant' },
  { feature: 'ghostInstinct', label: 'Ghost' },
  { feature: 'thrallInstinct', label: 'Thrall' },
];


const PCPlaybookTab = ({
  playbook, characterId, data, level, playbookOption, onSave, insertInstinctNote,
}: {
  playbook: PlaybookType;
  characterId: string;
  data: CharacterData | undefined;
  level: number;
  playbookOption: (typeof PLAYBOOKS)[number];
  onSave: (data: Partial<CharacterData>, base?: Partial<CharacterData>) => Promise<void>;
  insertInstinctNote: string | undefined;
}) => {
  const foxChooseOverride = playbook === 'fox' && data?.background === FOX_LIFE_OF_CRIME_BACKGROUND
    ? { count: 3, note: '+1 from A Life of Crime' }
    : undefined;

  const pfgLevels = playbook === 'would-be-hero' ? data?.typeMoveCheckListLevels?.['wbh-potential-for-greatness'] : undefined;
  const pfgDamageUpgrade = !!pfgLevels?.['pfg-damage'];
  const pfgHpUpgrade = !!pfgLevels?.['pfg-hp'];
  const damage = pfgDamageUpgrade ? 'd8' : playbookOption?.damage;
  const hpMax = pfgHpUpgrade ? (playbookOption?.hpMax ?? 0) + 4 : playbookOption?.hpMax;

  return (
    <div className={styles.layout}>
      <PlaybookColumns
        left={
          <ArrangeableColumn
            id="playbook-left"
            items={[
              {
                key: 'stats',
                label: 'Stats',
                node: (
                  <Stats
                    data={data}
                    onSave={onSave}
                    hpMax={hpMax}
                    damage={damage}
                    scoreInstruction={playbook === 'would-be-hero' ? WOULD_BE_HERO_SCORE_INSTRUCTION : undefined}
                  />
                ),
              },
              {
                key: 'background',
                label: 'Background',
                node: (
                  <Background playbookKey={playbook} options={BACKGROUND_OPTIONS[playbook]} level={level} data={data} onSave={onSave} />
                ),
              },
            ]}
          />
        }
        right={
          <ArrangeableColumn
            id="playbook-right"
            items={[
              {
                key: 'instinct',
                label: 'Instinct',
                node: (
                  <RadioSelect
                    playbookKey={playbook}
                    options={INSTINCT_OPTIONS[playbook]}
                    data={data}
                    onSave={onSave}
                    customKey="instinctCustom"
                    overrideNote={insertInstinctNote}
                  />
                ),
              },
              {
                key: 'appearance',
                label: 'Appearance',
                node: <Appearance rows={APPEARANCE_OPTIONS[playbook]} data={data} onSave={onSave} />,
              },
              {
                key: 'origin',
                label: 'Place of Origin',
                node: (
                  <RadioSelect
                    playbookKey={playbook}
                    title="Place of Origin"
                    options={PLACE_OF_ORIGIN_OPTIONS[playbook]}
                    data={data}
                    onSave={onSave}
                    dataKey="placeOfOrigin"
                    noCustom
                    instruction="Stonetop is your home, or close enough, but where are you (or your family) from originally? Pick an origin, then choose a matching name or make up your own — edit it in the header above."
                  />
                ),
              },
            ]}
          />
        }
      />
      <PlaybookColumns full={<Moves playbook={playbook} characterId={characterId} data={data} onSave={onSave} level={level} />} />
      <PlaybookColumns full={<SpecialPossessions config={SPECIAL_POSSESSIONS_OPTIONS[playbook]} data={data} onSave={onSave} level={level} chooseOverride={foxChooseOverride} />} />
      <PlaybookColumns
        left={PLAYBOOK_SECTIONS[playbook] ? (
          <Suspense fallback={<div className={styles.centered}><Spinner /></div>}>
            <Stack gap={6}>
              <ArrangeableColumn id="playbook-extras" items={PLAYBOOK_SECTIONS[playbook]!.map(({ key, label, Component }) => ({
                key, label, node: <Component data={data} onSave={onSave} />,
              }))} />
            </Stack>
          </Suspense>
        ) : undefined}
        right={<Introductions config={INTRODUCTIONS_OPTIONS[playbook]} data={data} onSave={onSave} />}
      />
    </div>
  );
};

interface SheetProps {
  game: GameSession;
  character: Character;
  playbookOption: (typeof PLAYBOOKS)[number];
  id: string;
  gameName: string;
  prosperity: number;
  nav: GameNav;
  updateCharacterName: (characterId: string, name: string) => Promise<void>;
  updateCharacterData: (characterId: string, data: Partial<CharacterData>, base?: Partial<CharacterData>) => Promise<void>;
  adjustCharacterStats: (characterId: string, deltas: Partial<Record<'statArmor' | 'statHp', number>>) => Promise<void>;
  setCrewNpcLink: ReturnType<typeof useGame>['setCrewNpcLink'];
  createCrewNpc: ReturnType<typeof useGame>['createCrewNpc'];
  createFollowerNpc: ReturnType<typeof useGame>['createFollowerNpc'];
  updateCrewNpc: ReturnType<typeof useGame>['updateCrewNpc'];
  logRoll: (roll: LoggedRoll) => Promise<void>;
  notesHtml: string | undefined;
  notesLock: NotesLock | undefined;
  notesActions: NotesActions;
}

interface CrewNpcActions {
  game: GameSession;
  characterId: string;
  onLinkNpc: (slot: number, npcId: string | null) => Promise<void>;
  onCreateNpc: (slot: number, npc: SteadingNPC) => Promise<void>;
  onEditNpc: ReturnType<typeof useGame>['updateCrewNpc'];
}

type PlaybookTabConfig = {
  id: string;
  label: string;
  render: (data: CharacterData | undefined, onSave: (data: Partial<CharacterData>, base?: Partial<CharacterData>) => Promise<void>, prosperity: number, crew: CrewNpcActions) => ReactNode;
  when?: (data: CharacterData | undefined) => boolean;
};

const lazyTab = (node: ReactNode): ReactNode => (
  <Suspense fallback={<div className={styles.centered}><Spinner /></div>}>{node}</Suspense>
);

const PLAYBOOK_TAB_CONFIGS: Partial<Record<PlaybookType, PlaybookTabConfig[]>> = {
  lightbearer: [{ id: 'invocations', label: 'Invocations', render: (data, onSave) => lazyTab(<LightbearerInvocations data={data} onSave={onSave} />) }],
  ranger: [{ id: 'animal-companion', label: 'Animal Companion', render: (data, onSave) => lazyTab(<RangerAnimalCompanion data={data} onSave={onSave} />) }],
  marshal: [{ id: 'crew', label: 'Crew', render: (data, onSave, prosperity, crew) => lazyTab(
    <MarshalCrew
      data={data}
      prosperity={prosperity}
      onSave={onSave}
      game={crew.game}
      characterId={crew.characterId}
      onLinkNpc={crew.onLinkNpc}
      onCreateNpc={crew.onCreateNpc}
      onEditNpc={crew.onEditNpc}
    />,
  ) }],
  blessed: [{ id: 'initiates-of-danu', label: 'Initiates of Danu', render: (data, onSave) => lazyTab(<BlessedInitiatesOfDanu data={data} onSave={onSave} />), when: (data) => data?.background === 'initiate' }],
};

const getPlaybookTabs = (playbook: PlaybookType, data: CharacterData | undefined) =>
  (PLAYBOOK_TAB_CONFIGS[playbook] ?? []).filter(({ when }) => !when || when(data));


const CharacterSheet = ({
  game, character, playbookOption, id, gameName, prosperity, nav,
  updateCharacterName, updateCharacterData, adjustCharacterStats, setCrewNpcLink,
  createCrewNpc, createFollowerNpc, updateCrewNpc, logRoll, notesHtml, notesLock, notesActions,
}: SheetProps) => {
  const sectionLayout = useSectionLayout(`hearthfire-layout-${character.playbook}`);
  const [arranging, setArranging] = useState(false);
  const [arrangeStatus, announce] = useState('');
  const headerRef = useRef<HTMLDivElement>(null);

  const toast = useToastOptional();
  const handleRoll = useCallback(
    (moveName: string, report: RollReport) => {
      const rollId = `${character.id}-${report.rollId}`;
      const previous = game.diceRolls?.find((roll) => roll.id === rollId);
      if (report.modeChange && !previous) {
        toast?.addToast('This roll is no longer in the shared log. The change is local only.', 'error');
        return;
      }
      const roll: LoggedRoll = {
        id: rollId,
        characterId: character.id,
        characterName: character.name?.trim() || '',
        moveName,
        stat: report.stat,
        resource: report.resource,
        dice: report.dice,
        dropped: report.dropped,
        mod: report.mod,
        total: report.total,
        mode: report.mode,
        band: report.band,
        ...(report.burned ? { burned: true } : {}),
        createdAt: previous?.createdAt ?? Date.now(),
      };
      logRoll(roll).catch(() => {});
    },
    [logRoll, character.id, character.name, game.diceRolls, toast],
  );

  // One roll context for the whole sheet, so every Move — Moves tab, Arcana mysteries, inserts — offers
  // rolling without threading. Memoized so the value reference only changes when the data or callback do.
  const onBurn = useCallback(async (rollId: string, total: number, band: string | null) => {
    try {
      await getGameSync(id).burnRoll(character.id, `${character.id}-${rollId}`, total, band);
    } catch (error) {
      if (getGameSync(id).getSnapshot().game?.diceRolls?.some((r) =>
        r.id === `${character.id}-${rollId}` && r.burned && r.total === total + 1)) return;
      toast?.addToast(error instanceof Error ? error.message : 'Could not burn XP.', 'error');
      throw error;
    }
  }, [id, character.id, toast]);
  const burnAvailable = canBurnBrightly({ ...character.data, statLevel: String(getCharacterLevel(character)) });
  const rollContextValue = useMemo(
    () => ({
      data: character.data, onRoll: handleRoll,
      burn: {
        available: burnAvailable, onBurn,
        isPaid: (rollId: string) => game.diceRolls?.some((r) => r.id === `${character.id}-${rollId}` && r.burned) ?? false,
      },
    }),
    [character.data, character.id, game.diceRolls, handleRoll, burnAvailable, onBurn],
  );

  const handleSaveCharacterData = useCallback(
    (data: Partial<CharacterData>, base?: Partial<CharacterData>) => updateCharacterData(character.id, data, base),
    [updateCharacterData, character.id]
  );

  const handleAdjustCharacterStats = useCallback(
    (deltas: Partial<Record<'statArmor' | 'statHp', number>>) => adjustCharacterStats(character.id, deltas),
    [adjustCharacterStats, character.id]
  );

  const handleSaveCharacterName = useCallback(
    (name: string) => updateCharacterName(character.id, name),
    [updateCharacterName, character.id]
  );

  const handleCrewNpcLink = useCallback(
    (slot: number, npcId: string | null) => setCrewNpcLink(character.id, slot, npcId),
    [setCrewNpcLink, character.id],
  );
  const handleCrewNpcCreate = useCallback(
    (slot: number, npc: SteadingNPC) => createCrewNpc(character.id, slot, npc),
    [createCrewNpc, character.id],
  );
  const crewNpcActions = useMemo<CrewNpcActions>(() => ({
    game,
    characterId: character.id,
    onLinkNpc: handleCrewNpcLink,
    onCreateNpc: handleCrewNpcCreate,
    onEditNpc: updateCrewNpc,
  }), [game, character.id, handleCrewNpcLink, handleCrewNpcCreate, updateCrewNpc]);

  const { data: characterData, playbook } = character;

  useAutoFollowers(characterData?.specialPossessions, characterData?.inserts, handleSaveCharacterData);

  const canAddInsert = (characterData?.inserts ?? []).length < INSERT_TABS.length;
  const characterName = character.name?.trim();
  const playbookLabel = `${playbookOption.label} Playbook`;

  const pageTitle = characterName
    ? `${characterName} — ${playbookLabel} — Hearthfire`
    : `${playbookLabel} — Hearthfire`;

  const playbookTabs = getPlaybookTabs(playbook, characterData);

  const level = getCharacterLevel(character);
  const features = resolvePlaybookFeatures(characterData);
  const insertInstinctMatch = INSERT_INSTINCT_KEYS.find(({ feature }) => !!features[feature]);
  // A marked arcana consequence can replace the Instinct (e.g. the Lidless Orb's "Disgust"); show its
  // text. Falls back to the insert-instinct note. Either way the Instinct section renders read-only.
  const consequenceInstinct = getMarkedInstinctOverride(characterData);
  const insertInstinctNote = consequenceInstinct
    ? `Replaced: ${consequenceInstinct}`
    : insertInstinctMatch
      ? `Replaced by your ${insertInstinctMatch.label} instinct`
      : undefined;

  const showInvocationsBadge = computeInvocationBadge(playbook, level, features);

  // Stable ref so useInsertTabs can call setActiveIndex without being a dep of tabs
  const setActiveIndexRef = useRef<(i: number) => void>(() => {});

  // Every tab that precedes the inserts: the three static tabs plus this playbook's own. Built
  // separately from `tabs` so useInsertTabs can be handed the count — it needs it before the
  // insert tabs, which depend on the hook's own remove handlers, can be built.
  const nonInsertTabs = useMemo(() => [
    {
      id: 'pc-playbook',
      label: 'PC Playbook',
      content: <PCPlaybookTab playbook={playbook} characterId={character.id} data={characterData} level={level} playbookOption={playbookOption} onSave={handleSaveCharacterData} insertInstinctNote={insertInstinctNote} />,
    },
    {
      id: 'inventory',
      label: 'Inventory',
      content: <Inventory data={characterData} prosperity={prosperity} onSave={handleSaveCharacterData} />,
    },
    {
      id: 'arcana',
      label: 'Arcana',
      // Arcana alone needs the transactional stat-adjuster, for the Armor/HP deltas a marked
      // consequence applies; every other tab here only takes onSave.
      content: lazyTab(<ArcanaTab data={characterData} onSave={handleSaveCharacterData} adjustCharacterStats={handleAdjustCharacterStats} />),
    },
    ...playbookTabs.map(({ id: tabId, label, render }) => ({
      id: tabId,
      label,
      badge: tabId === 'invocations' && showInvocationsBadge
        ? <span className={tabBadgeClass} aria-label="New Invocation available" />
        : undefined,
      badgeTooltip: tabId === 'invocations' && showInvocationsBadge
        ? 'A new Invocation can be selected'
        : undefined,
      content: render(characterData, handleSaveCharacterData, prosperity, crewNpcActions),
    })),
  ], [character.id, characterData, playbook, level, playbookOption, handleSaveCharacterData, handleAdjustCharacterStats, insertInstinctNote, playbookTabs, showInvocationsBadge, prosperity, crewNpcActions]);

  const {
    addTabOpen,
    removeInsert,
    removeInsertHandlers,
    handleOpenAddTab,
    handleCloseAddTab,
    handleCloseRemoveInsert,
    handleConfirmRemoveInsert,
    handleAddInsert,
  } = useInsertTabs(
    character,
    handleSaveCharacterData,
    nonInsertTabs.length,
    useCallback((i: number) => setActiveIndexRef.current(i), []),
  );

  const followerNpcs = useMemo<FollowerNpcs>(() => ({
    game, characterId: character.id,
    create: (follower, npc) => createFollowerNpc(character.id, follower, npc),
    update: updateCrewNpc,
  }), [game, character.id, createFollowerNpc, updateCrewNpc]);

  const tabs = useMemo(() => [
    ...nonInsertTabs,
    ...(characterData?.inserts ?? []).map((insertId) => {
      // An id can outlive its definition — a doc may name an insert this build doesn't have — so
      // fall back to the raw id with an empty, non-removable tab rather than dropping the data.
      const insert = getInsertTab(insertId);
      const label = insert?.label ?? insertId;
      return {
        id: insertId,
        label,
        content: insert ? lazyTab(<insert.Component data={characterData} onSave={handleSaveCharacterData} followerNpcs={followerNpcs} />) : null,
        onRemove: insert ? removeInsertHandlers[insert.id] : undefined,
        removeTooltip: `Remove ${label}`,
      };
    }),
  ], [nonInsertTabs, characterData, handleSaveCharacterData, removeInsertHandlers, followerNpcs]);

  const { activeIndex, setActiveIndex: setActiveIndexFn, handleActiveChange: hashHandleActiveChange } = useHashTabs(tabs);
  const canArrange = ['pc-playbook', 'inventory'].includes(tabs[activeIndex]?.id ?? '');
  // Mirror the latest tab setter into a ref (written post-commit, not during
  // render) so the stable badge-dismiss callback at line ~253 can call it.
  useInsertionEffect(() => {
    setActiveIndexRef.current = setActiveIndexFn;
  });

  const handleActiveChange = useCallback((i: number) => {
    hashHandleActiveChange(i);
    // Derive the absolute index from the built tabs array so adding/removing a
    // leading static tab can't silently break badge dismissal.
    const invocationsTabAbsoluteIndex = tabs.findIndex((t) => t.id === 'invocations');
    if (showInvocationsBadge && invocationsTabAbsoluteIndex !== -1 && i === invocationsTabAbsoluteIndex) {
      // Fire-and-forget: badge dismissal is best-effort, losing it on failure is acceptable UX
      handleSaveCharacterData(featurePatch(characterData, { lightbearerInvocationsBadgeDismissedAt: level })).catch(() => {});
    }
  }, [hashHandleActiveChange, showInvocationsBadge, tabs, handleSaveCharacterData, characterData, level]);

  return (
    <CharacterRollContext.Provider value={rollContextValue}>
    <PageLayout
      title={characterName || playbookLabel}
      titleLabel="Edit character name"
      subtitle={characterName ? playbookLabel : undefined}
      icon={<Icon playbookIcon={playbook} />}
      gameId={id}
      nav={nav}
      onSaveTitle={handleSaveCharacterName}
      diceRoller={{ rollerId: character.id, rollerName: characterName || '', onRoll: logRoll, rolls: game.diceRolls }}
    >
      <PageMeta
        title={pageTitle}
        description={`${playbookLabel} for ${gameName}. Track background, stats, moves, and more.`}
      />
      <ScrollToTop sentinelRef={headerRef} />
      <div ref={headerRef} />
      {playbookOption.description && (
        <Text font="serif" size="lg" italic className={styles.description}>{playbookOption.description}</Text>
      )}
      {canArrange && (
        <div className={styles.arrange}>
          {arranging && <Button variant="ghost" size="sm" onClick={() => {
            sectionLayout.reset();
            announce("Layout reset to the book's order.");
          }}>Reset layout</Button>}
          <Button variant="secondary" size="sm" onClick={() => setArranging((active) => !active)}>
            {arranging ? 'Done arranging' : 'Arrange sections'}
          </Button>
        </div>
      )}
      <div className={styles.srOnly} role="status" aria-atomic="true">{arrangeStatus}</div>
      <ArrangeContext.Provider value={{ ...sectionLayout, arranging, announce }}>
        <Tabs
          aria-label="Character sections"
          className={styles.tabs}
          tabs={tabs}
          activeIndex={activeIndex}
          onActiveChange={handleActiveChange}
          onAdd={canAddInsert ? handleOpenAddTab : undefined}
        />
      </ArrangeContext.Provider>
      <SharedNotes notesKey={character.id} html={notesHtml} lock={notesLock} actions={notesActions} />
      {/* Mounted only while open so per-open UI state resets on each open. */}
      {addTabOpen && (
        <AddInsertModal open={addTabOpen} onClose={handleCloseAddTab} onAdd={handleAddInsert} existingInserts={characterData?.inserts ?? []} />
      )}
      {removeInsert !== null && (
        <RemoveInsertModal open={removeInsert !== null} insert={removeInsert} onClose={handleCloseRemoveInsert} onConfirm={handleConfirmRemoveInsert} />
      )}
    </PageLayout>
    </CharacterRollContext.Provider>
  );
};

const CharacterPlaybookContent = ({ g, id, playbook, updateCharacterName, updateCharacterData, adjustCharacterStats, setCrewNpcLink, createCrewNpc, createFollowerNpc, updateCrewNpc, logRoll, notesActions }: {
  g: GameSession;
  id: string;
  playbook: PlaybookType;
  updateCharacterName: (characterId: string, name: string) => Promise<void>;
  updateCharacterData: (characterId: string, data: Partial<CharacterData>, base?: Partial<CharacterData>) => Promise<void>;
  adjustCharacterStats: (characterId: string, deltas: Partial<Record<'statArmor' | 'statHp', number>>) => Promise<void>;
  setCrewNpcLink: ReturnType<typeof useGame>['setCrewNpcLink'];
  createCrewNpc: ReturnType<typeof useGame>['createCrewNpc'];
  createFollowerNpc: ReturnType<typeof useGame>['createFollowerNpc'];
  updateCrewNpc: ReturnType<typeof useGame>['updateCrewNpc'];
  logRoll: (roll: LoggedRoll) => Promise<void>;
  notesActions: NotesActions;
}) => {
  const prosperity = g.steading?.prosperity ?? 0;
  const playbookOption = getPlaybook(playbook);
  const character = g.characters.find((c) => c.playbook === playbook);

  if (!playbookOption) {
    return (
      <PageLayout simple>
        <div className={styles.centered}>
          <Heading as="h2" size="md">Playbook not found</Heading>
          <Button as={Link} to="/game" variant="secondary">Back to Game</Button>
        </div>
      </PageLayout>
    );
  }

  if (!character) {
    return (
      <PageLayout simple>
        <div className={styles.centered}>
          <Heading as="h2" size="md">Character not found</Heading>
          <Button as={Link} to="/game" variant="secondary">Back to Game</Button>
        </div>
      </PageLayout>
    );
  }

  const nav = buildGameNav(g, `/game/${playbook}`);

  return (
    <CharacterSheet
      // Forces a full remount on character switch: the route only changes the
      // `:playbook` param, so React Router reuses this element in place. Without
      // this key, components with internal state derived from `data` (e.g. the
      // Inventory RepeaterFields) keep the previous character's state and save
      // it back under the new character (see #294).
      key={character.id}
      character={character}
      game={g}
      playbookOption={playbookOption}
      id={id}
      gameName={g.name || DEFAULT_GAME_NAME}
      prosperity={prosperity}
      nav={nav}
      updateCharacterName={updateCharacterName}
      updateCharacterData={updateCharacterData}
      adjustCharacterStats={adjustCharacterStats}
      setCrewNpcLink={setCrewNpcLink}
      createCrewNpc={createCrewNpc}
      createFollowerNpc={createFollowerNpc}
      updateCrewNpc={updateCrewNpc}
      logRoll={logRoll}
      notesHtml={g.notes?.[character.id]}
      notesLock={g.notesLocks?.[character.id]}
      notesActions={notesActions}
    />
  );
};

export const CharacterPlaybook = () => {
  const { playbook = '' } = useParams<{ playbook: string }>();
  const id = requireSessionGameId();
  const { game, loading, error, updateCharacterName, updateCharacterData, adjustCharacterStats, setCrewNpcLink, createCrewNpc, createFollowerNpc, updateCrewNpc, logRoll, updateNotes, claimNotesLock, refreshNotesLock, releaseNotesLock } = useGame(id);
  const notesActions = useNotesActions({ updateNotes, claimNotesLock, refreshNotesLock, releaseNotesLock });

  return (
    <GameGuard loading={loading} error={error} game={game} errorBackTo="/game" errorBackLabel="Back to Game">
      {(g) => (
        <CharacterPlaybookContent
          g={g}
          id={id}
          playbook={playbook as PlaybookType}
          updateCharacterName={updateCharacterName}
          updateCharacterData={updateCharacterData}
          adjustCharacterStats={adjustCharacterStats}
          setCrewNpcLink={setCrewNpcLink}
          createCrewNpc={createCrewNpc}
          createFollowerNpc={createFollowerNpc}
          updateCrewNpc={updateCrewNpc}
          logRoll={logRoll}
          notesActions={notesActions}
        />
      )}
    </GameGuard>
  );
};
