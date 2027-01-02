import { useEffect, useMemo, type SyntheticEvent } from 'react';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useCampaignCharacter } from '@/lib/campaignCharacter';
import { useGMContextStore } from '@/state/gmContextStore';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { getCriticalInjuries, getWeapons } from '@shared/data/GameDataLoader';
import { useCatalogStore } from '@/state/catalogStore';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { GmControlNotice, useGmControlled } from '@/components/character/GmControl';
import { FireNotice } from '@/components/netrunning/FireNotice';
import { PlaceBlast } from '@/components/combat/PlaceBlast';
import { DefensePanel, useFetchDefenses } from '@/components/netrunning/DefensePanel';
import { TimedPenaltyNotice } from '@/components/netrunning/TimedPenaltyNotice';
import { catalogAvailability } from '@/components/catalog/catalogAvailability';
import { CombatLog } from '@/components/combat/board/CombatLog';
import { ContactCards } from '@/components/combat/board/ContactCards';
import { ByHandNotice, EnemyTurn, useEnemyTurns } from '@/components/combat/board/EnemyTurn';
import { FightSetup } from '@/components/combat/board/FightSetup';
import { LastResult } from '@/components/combat/board/LastResult';
import { YourAction } from '@/components/combat/board/YourAction';
import { StatusBar } from '@/components/combat/board/StatusBar';
import { TurnOrder } from '@/components/combat/board/TurnOrder';
import { ThemeScope } from '@/components/ui/theme-scope';
import { CarePanel } from '@/components/combat/CarePanel';
import { FacedownChoice } from '@/components/combat/FacedownChoice';
import { DeathSave } from '@/components/combat/DeathSave';
import { SpeedwareLine } from '@/components/combat/SpeedwareLine';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { injuryTitle } from '@shared/combat/injuredParts';
import { woundLabel } from './combatHelpers';

const CONTROLS = 'button, input, select, textarea, label, [role="option"]';

export function CombatPage() {
  const status = useCombatStore((s) => s.status);
  const loading = useCombatStore((s) => s.loading);
  const error = useCombatStore((s) => s.error);
  const fetchStatus = useCombatStore((s) => s.fetchStatus);
  const fetchEncounter = useCombatStore((s) => s.fetchEncounter);
  const refreshFight = useCombatStore((s) => s.refreshFight);
  const clearError = useCombatStore((s) => s.clearError);
  const setLastResult = useCombatStore((s) => s.setLastResult);
  const markLastOld = useCombatStore((s) => s.markLastOld);
  const encounter = useCombatStore((s) => s.encounter);
  const { activeCampaign, fetchActiveCampaign } = useCampaignStore();
  const gmPlays = useGmControlled(activeCampaign?.id);
  const activeCharacter = useCampaignCharacter(activeCampaign?.id)?.character ?? null;
  const { registerContext, unregisterContext } = useGMContextStore();
  const catalogStatus = useCatalogStore((s) => s.status);
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const catalogRows = useMemo(
    () => ({ weapons: getWeapons(), injuries: getCriticalInjuries() }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog reads
    [catalogVersion],
  );

  // Bootstrap activeCampaign on mount (handles direct navigation to /combat)
  useEffect(() => {
    if (!activeCampaign) {
      fetchActiveCampaign();
      return;
    }
    fetchStatus(activeCampaign.id);
    fetchEncounter(activeCampaign.id);
    void useNetrunningStore.getState().fetchState(activeCampaign.id); // #562: Black ICE rows in the tracker
  }, [activeCampaign?.id, fetchStatus, fetchEncounter, fetchActiveCampaign]);

  useFetchDefenses(activeCampaign?.id);
  const enemyTurn = useEnemyTurns(activeCampaign?.id, encounter);

  // Inject combat state into gmContextStore so the AI GM is aware of combat status
  useEffect(() => {
    if (!status) return;
    const { hp, armor, critical_injuries, death_save_penalty } = status;
    registerContext('combat', {
      playerHP: hp.current,
      playerMaxHP: hp.max,
      woundState: woundLabel(hp.current, hp.max),
      armorHead: { current: armor.head_sp.current, max: armor.head_sp.max },
      armorBody: { current: armor.body_sp.current, max: armor.body_sp.max },
      activeInjuries: critical_injuries.map(i => ({ name: injuryTitle(i), treated: i.treated, quick_fixed: i.quick_fixed === true })),
      deathSaveActive: hp.current <= 0 && !status.dead,
      dead: !!status.dead,
      deathSavePenaltyTotal: death_save_penalty,
    });
    return () => { unregisterContext('combat'); };
  }, [status, registerContext, unregisterContext]);

  if (!activeCampaign && !loading) {
    return (
      <div className="p-6">
        <Card>
          <CardContent className="p-6 text-center text-muted-foreground">
            No active campaign. Activate a campaign from the Dashboard.
          </CardContent>
        </Card>
      </div>
    );
  }

  // Only the first load: a refresh must not unmount the open tab, the typed fields and the result of the last action
  if (loading && !status) return <div className="p-6 text-muted-foreground">Loading combat status…</div>;

  if (!activeCampaign) return null;
  const campaignId = activeCampaign.id;
  const name = activeCharacter?.name ?? 'Player';
  const again = () => refreshFight(campaignId);
  const fight = `${campaignId}/${encounter?.id ?? ''}`;
  const care = <CarePanel key={campaignId} campaignId={campaignId} characterName={name} status={status} setLastResult={setLastResult} refreshFight={refreshFight} />;
  /** Whoever touches a control sets up the next Action; moving the focus does not. */
  const settingUp = (e: SyntheticEvent) => { if ((e.target as Element).closest?.(CONTROLS)) markLastOld(); };

  return (
    <ThemeScope.Provider value="combat-board">
      <div className="combat-board @container h-full overflow-y-auto">
        <div className="flex h-full min-h-[44rem] flex-col @max-4xl:h-auto">
          <StatusBar campaignId={campaignId} name={name} status={status} encounter={encounter}>
            {encounter && (
              <Dialog key={fight}>
                <DialogTrigger asChild><Button variant="outline">Care and repairs</Button></DialogTrigger>
                <DialogContent aria-describedby={undefined} className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
                  <DialogHeader><DialogTitle>Care and repairs</DialogTitle></DialogHeader>
                  {care}
                </DialogContent>
              </Dialog>
            )}
          </StatusBar>
          {error && (
            <button type="button" className="flex shrink-0 items-center justify-between border-b border-danger/50 bg-danger/10 px-3 py-2 text-left text-sm text-danger" onClick={clearError}>
              <span role="alert">{error}</span>
              <span className="ml-4 text-xs">✕ dismiss</span>
            </button>
          )}
          {encounter && <TurnOrder encounter={encounter} />}
          <FightSetup key={campaignId} campaignId={campaignId} name={name} encounter={encounter} />
          <div className="grid min-h-0 flex-1 gap-3 p-3 @4xl:grid-cols-[minmax(0,1fr)_20rem] @7xl:grid-cols-[minmax(0,1fr)_26rem]">
            <div className="flex min-h-0 min-w-0 flex-col gap-3">
              <ContactCards campaignId={campaignId} encounter={encounter} />
              {enemyTurn && encounter && <EnemyTurn campaignId={campaignId} encounter={encounter} status={status} />}
              {/* #788: out of sight during an enemy's Turn, so what was set up is still there afterwards */}
              <div hidden={enemyTurn} className="flex min-h-0 flex-1 flex-col" onClickCapture={settingUp} onChangeCapture={settingUp}>
                <YourAction
                  campaignId={campaignId} character={activeCharacter} encounter={encounter}
                  setLastResult={setLastResult} status={status} onAttacked={again}
                  before={(
                    <>
                      <ByHandNotice campaignId={campaignId} encounter={encounter} />
                      <CatalogNotice availability={catalogAvailability(catalogStatus, catalogVersion, catalogRows.weapons)} label="weapons" />
                      <CatalogNotice
                        availability={catalogAvailability(catalogStatus, catalogVersion, catalogRows.injuries)}
                        label="critical injuries"
                        detail="Critical Injuries from combat are not recorded until the table is in the catalog."
                      />
                      <GmControlNotice controlled={gmPlays} />
                      <DeathSave key={`dying/${fight}/${encounter?.turn_version ?? ''}`} campaignId={campaignId} status={status} encounter={encounter} onDone={again} />
                      <FacedownChoice key={`facedown/${campaignId}/${status?.facedown?.last?.id ?? ''}`} campaignId={campaignId} />
                      <FireNotice campaignId={campaignId} />
                      <TimedPenaltyNotice campaignId={campaignId} />
                      <PlaceBlast key={`blast/${fight}/${encounter?.blast?.id ?? ''}`} campaignId={campaignId} encounter={encounter} onPlaced={again} />
                    </>
                  )}
                  more={!encounter && (
                    <div className="grid items-start gap-3 @6xl:grid-cols-2">
                      <div className="space-y-3 empty:hidden">
                        <SpeedwareLine key={`speed/${campaignId}`} campaignId={campaignId} />
                        <DefensePanel key={campaignId} campaignId={campaignId} fetches={false} />
                      </div>
                      {care}
                    </div>
                  )}
                />
              </div>
            </div>
            <aside aria-label="What happened" className="flex min-h-0 flex-col gap-3 @max-4xl:max-h-[40rem]">
              <LastResult campaignId={campaignId} />
              <CombatLog />
            </aside>
          </div>
        </div>
      </div>
    </ThemeScope.Provider>
  );
}
