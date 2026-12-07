import { expect, it } from 'vitest';
import type { Conversation, Projection } from '../../../model/business';
import { emptyView } from './view';
import { selectGroups, selectSidebarRows } from './sidebar';

const projection: Projection = { phase:'ready', coverage:'complete', generation:'g', viewVersion:'1', statusVersion:'1' };
function conversation(id:string, runtimeId:string, environmentId?:string, extra:Partial<Conversation>={}):Conversation {
  return {conversationId:id,runtimeId,name:id,mode:'single',agentId:'a',revision:'1',executionState:'idle',availability:'unknown',archived:false,pinned:false,lastActivityAt:'1',capabilities:{send:{supported:true},configure:{supported:false},members:{supported:false}},presentation:{kind:'standard',visibleInSidebar:true,...(environmentId?{environmentId,environmentName:environmentId}:{})},...extra};
}
it('joins missing computer metadata only through a unique explicit environment in the authorized view',()=>{
  const v=emptyView();v.conversations=[conversation('missing','r'),conversation('known','r','desktop'),conversation('other','s','other-desktop')];
  const groups=selectGroups({dimension:'computer'})(v,projection).items;
  expect(groups).toHaveLength(2);const group=groups.find(g=>g.displayName==='desktop')!;expect(group.count).toBe(2);
  const first=selectSidebarRows({group:{dimension:'computer',groupKey:group.groupKey},limit:1})(v,projection);
  const next=selectSidebarRows({group:{dimension:'computer',groupKey:group.groupKey},limit:1,cursor:first.nextCursor!})(v,projection);
  expect([...first.items,...next.items].map(c=>c.conversationId).sort()).toEqual(['known','missing']);
});
it('uses the same computer identity before pin, archive, title and runtime filters',()=>{
  const v=emptyView();v.conversations=[conversation('missing','r'),conversation('known','r','desktop',{pinned:true,archived:true})];
  const query={dimension:'computer' as const,pin:'unpinned' as const,archive:'active' as const,titleQuery:'missing',runtimeId:'r'};
  const group=selectGroups(query)(v,projection).items[0];expect(group.displayName).toBe('desktop');expect(group.count).toBe(1);
  expect(selectSidebarRows({pin:'unpinned',archive:'active',titleQuery:'missing',runtimeId:'r',group:{dimension:'computer',groupKey:group.groupKey}})(v,projection).items.map(c=>c.conversationId)).toEqual(['missing']);
});
it('preserves ambiguous and unknown environments, even with identical display names or runtime-shaped IDs',()=>{
  const v=emptyView();v.conversations=[conversation('a','r','first'),conversation('b','r','second'),conversation('missing','r'),conversation('unknown','ecd-other'),conversation('named','s','ecd-other')];
  v.conversations[0].presentation!.environmentName='Same';v.conversations[1].presentation!.environmentName='Same';
  const groups=selectGroups({dimension:'computer'})(v,projection).items;expect(groups).toHaveLength(5);expect(new Set(groups.map(g=>g.groupKey)).size).toBe(5);
  for(const group of groups)expect(selectSidebarRows({group:{dimension:'computer',groupKey:group.groupKey}})(v,projection).items).toHaveLength(1);
});
it('does not use invisible carriers as environment evidence or change Agent grouping',()=>{
  const v=emptyView();v.conversations=[conversation('visible','r'),conversation('hidden','r','desktop')];v.conversations[1].presentation!.visibleInSidebar=false;
  expect(selectGroups({dimension:'computer'})(v,projection).items[0].displayName).toBe('r');
  expect(selectGroups({dimension:'agent'})(v,projection).items).toMatchObject([{kind:'unknown',count:1}]);
});
