// Preserve the reported owner chain, including rollout-specific ReplicaSets and Jobs.
export const controllers = [
  'Deployment',
  'StatefulSet',
  'DaemonSet',
  'CronJob',
  'Job',
  'ReplicaSet',
] as const;

export function kubernetes(get: (key: string) => string) {
  const cluster = get('cluster_name'),
    clusterId = get('cluster_uid');
  const namespace = get('kube_ns'),
    namespaceId = get('kube_ns_uid');
  const node = get('node_name') || get('node_uid');
  const pod = get('pod_name'),
    uid = get('pod_uid');
  const container = get('container_name');
  const owners = controllers.flatMap((kind) => {
    const prefix = kind.toLowerCase();
    const name = get(prefix + '_name'),
      uid = get(prefix + '_uid');
    return name || uid ? [{ kind, name: name || uid, uid }] : [];
  });
  if (
    !cluster &&
    !clusterId &&
    !node &&
    !namespace &&
    !namespaceId &&
    !pod &&
    !uid &&
    !container &&
    !owners.length
  )
    return;
  const owner = owners[0];
  const scope = [
    get('scope_env') || get('legacy_env'),
    get('scope_ns'),
    get('svc'),
    clusterId,
    clusterId ? '' : cluster,
    namespaceId,
    namespaceId ? '' : namespace,
  ];
  const workloadKey = JSON.stringify([...scope, owner?.kind, owner?.uid || owner?.name]);
  // A pod name can be reused. Without a UID keep each observation separate.
  const podKey = uid ? JSON.stringify([...scope, uid]) : undefined;
  return {
    cluster,
    clusterId,
    namespace: namespace || namespaceId,
    node,
    pod: pod || uid,
    container,
    owners,
    workloadKey,
    podKey,
  };
}
