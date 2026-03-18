import { useRef, useEffect, useState } from 'react';
import ForceGraph2D from 'react-force-graph-2d';
import type { NpcRow, NpcRelationRow } from '@shared/types/npc';

interface GraphNode { id: string; name: string; isSelf: boolean; relationType?: string; }
interface GraphLink { source: string; target: string; label: string; }

export function NpcRelationGraph({
  npc,
  relations,
  allNpcs,
}: {
  npc: NpcRow;
  relations: NpcRelationRow[];
  allNpcs: NpcRow[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ width: 400, height: 260 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setDimensions({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const nodes: GraphNode[] = [{ id: npc.id, name: npc.name, isSelf: true }];
  const links: GraphLink[] = [];

  for (const rel of relations) {
    if (rel.target_npc_id && rel.target_npc_id !== npc.id) {
      const target = allNpcs.find((n) => n.id === rel.target_npc_id);
      if (target) {
        if (!nodes.find((n) => n.id === target.id)) {
          nodes.push({ id: target.id, name: target.name, isSelf: false, relationType: rel.relation_type });
        }
        links.push({ source: npc.id, target: rel.target_npc_id, label: rel.relation_type });
      } else {
        // NPC no longer in store — use stored label as fallback node
        const fallbackId = rel.target_npc_id;
        if (!nodes.find((n) => n.id === fallbackId)) {
          nodes.push({ id: fallbackId, name: rel.target_label ?? 'Unknown', isSelf: false, relationType: rel.relation_type });
        }
        links.push({ source: npc.id, target: fallbackId, label: rel.relation_type });
      }
    } else if (!rel.target_npc_id && rel.target_label) {
      const virtualId = `__freetext__${rel.id}`;
      nodes.push({ id: virtualId, name: rel.target_label, isSelf: false, relationType: rel.relation_type });
      links.push({ source: npc.id, target: virtualId, label: rel.relation_type });
    }
  }

  const graphData = { nodes, links };

  return (
    <div ref={containerRef} className="w-full h-full bg-void/60">
      <ForceGraph2D
        width={dimensions.width}
        height={dimensions.height}
        graphData={graphData}
        nodeLabel="name"
        linkLabel="label"
        nodeColor={(node) => (node as GraphNode).isSelf ? '#00e5ff' : '#4a4a6a'}
        nodeRelSize={6}
        linkColor={() => '#2a2a4a'}
        linkDirectionalArrowLength={4}
        linkDirectionalArrowRelPos={1}
        backgroundColor="transparent"
        nodeCanvasObjectMode={() => 'after'}
        nodeCanvasObject={(node, ctx, globalScale) => {
          const n = node as GraphNode & { x: number; y: number };
          const fontSize = Math.max(10 / globalScale, 4);
          ctx.font = `${fontSize}px monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillStyle = n.isSelf ? '#00e5ff' : '#8888aa';
          ctx.fillText(n.name, n.x, n.y + 8);
          if (!n.isSelf && n.relationType) {
            const labelSize = Math.max(8 / globalScale, 3);
            ctx.font = `${labelSize}px monospace`;
            ctx.fillStyle = '#555577';
            ctx.fillText(n.relationType, n.x, n.y + 8 + fontSize + 2);
          }
        }}
      />
    </div>
  );
}
