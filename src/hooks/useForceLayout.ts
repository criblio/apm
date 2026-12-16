import { useEffect, useState } from 'react';
import type { EdgeKind } from '../api/types';
/**
 * APM-typed wrapper over the shared d3-force simulation driver
 * (@criblio/app-utils/graph, extracted from this app). The generic hook
 * owns the physics/lifecycle; this file pins the APM datum types so
 * DependencyGraph and IsometricGraph keep their existing contracts.
 */
import {
  useForceLayout as useForceLayoutGeneric,
  type ForceNode,
} from '@criblio/app-utils/graph';
import type { SimulationLinkDatum } from 'd3-force';

export interface SimNode extends ForceNode {
  id: string;
  size: number;
}

export interface SimLink extends SimulationLinkDatum<SimNode> {
  /**
   * Stable identity: `kind\0parent\0child`. An rpc and a messaging edge
   * can join the same pair of services; without an id the framework's
   * `linkKeys` tells them apart only by array position (`a>b`, `a>b#1`),
   * so a refresh that reorders them pours one edge's metrics onto the other.
   */
  id: string;
  /** Call count aggregated on this edge. */
  value: number;
  /** Error count on this edge. */
  errorCount: number;
  /** p95 latency (μs) of the child span on this edge. */
  p95DurUs: number;
  /** Edge kind — 'rpc' (parent→child span) or 'messaging' (kafka etc.). */
  kind: EdgeKind;
  /** Topic name for messaging edges, undefined for rpc. */
  topic?: string;
}

interface Options {
  nodes: SimNode[];
  links: SimLink[];
  width: number;
  height: number;
  nodeRadius: (n: SimNode) => number;
}

export function useForceLayout(options: Options) {
  const { simNodesRef, simLinksRef, ...layout } = useForceLayoutGeneric<SimNode, SimLink>(options);
  const [simNodes, setSimNodes] = useState<SimNode[]>([]);
  const [simLinks, setSimLinks] = useState<SimLink[]>([]);

  // The framework installs new arrays in its effect on topology or size
  // changes. Publish them in the same batch. D3 mutates positions in place
  // and layout.tick drives subsequent frames without copying the graph.
  useEffect(() => {
    setSimNodes(simNodesRef.current);
    setSimLinks(simLinksRef.current);
  }, [options.nodes, options.links, options.width, options.height, simNodesRef, simLinksRef]);

  return { ...layout, simNodes, simLinks };
}
