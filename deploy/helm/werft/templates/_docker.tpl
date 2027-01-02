{{/*
The two admission policies and their bindings, drawn while a docker
namespace is (ap.dockerNamespaces, current or previous). Cluster-scoped, so
named for the namespace and fullname both, as the node reader is, and kept
on uninstall with the namespace they guard: a namespace labelled privileged
is never left without them.
*/}}
{{- define "ap.dockerPolicies" -}}
{{- $docker := include "ap.dockerNamespaces" . | fromJson -}}
{{- $dockerNamespaces := compact (list $docker.current $docker.previous) -}}
{{- $workers := include "ap.workerNamespaces" . | fromJson -}}
{{- $workerNamespaces := compact (list $workers.current $workers.previous) -}}
{{- $vm := (include "ap.workerRuntimeClasses" . | fromJson).vm -}}
{{- $installation := include "ap.installationId" . -}}
{{- $suffix := printf "%s/%s" .Release.Namespace (include "ap.fullname" .) | sha256sum | trunc 10 -}}
{{- $dockerPods := printf "%s-docker-pods-%s" (include "ap.fullname" .) $suffix -}}
{{- $noPrivileged := printf "%s-workers-no-privileged-%s" (include "ap.fullname" .) $suffix -}}
{{- $privileged := "has(c.securityContext) && has(c.securityContext.privileged) && c.securityContext.privileged" -}}
{{- $start := include "ap.dockerStartConfigMap" . -}}
{{- /* Where the docker slot mounts its start script, and runs it: the scheduler's DOCKER_START_* in specs.ts. */ -}}
{{- $startDir := "/opt/werft-docker" -}}
{{- $command := list "/bin/sh" (printf "%s/docker-start.sh" $startDir) -}}
{{- /* The init container that makes the docker disk's image file: the scheduler's DOCKER_DISK_COMMAND in specs.ts. */ -}}
{{- $diskCommand := list "/bin/sh" "-c" "set -e; truncate -s \"$WERFT_DOCKER_DISK_BYTES\" /disk/docker.img; exec mkfs.xfs -q -f /disk/docker.img" -}}
{{- $match := dict "resourceRules" (list (dict "apiGroups" (list "") "apiVersions" (list "v1") "operations" (list "CREATE" "UPDATE") "resources" (list "pods" "pods/ephemeralcontainers"))) -}}
# Every Pod in a docker namespace, whoever makes it: the highest level's VM
# only, with the worker labels (so the worker NetworkPolicy holds it), nothing
# of the node's, the worker's ServiceAccount without a token, privileged only
# in the slot named docker, which runs worker.vm.docker.image and the chart's
# start script as the scheduler makes it, and the worker slot as the scheduler
# makes it.
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: {{ $dockerPods }}
  labels:
    {{- include "ap.labels" (dict "root" . "component" "worker") | nindent 4 }}
  annotations:
    helm.sh/resource-policy: keep
spec:
  failurePolicy: Fail
  matchConstraints:
    {{- toYaml $match | nindent 4 }}
  variables:
    - name: containers
      expression: >-
        object.spec.containers
        + (has(object.spec.initContainers) ? object.spec.initContainers : [])
        + (has(object.spec.ephemeralContainers) ? object.spec.ephemeralContainers : [])
    - name: enrollVolumes
      expression: >-
        has(object.spec.volumes) ? object.spec.volumes.filter(v, {{ include "ap.enrollVolumeRule" . }}).map(v, v.name) : []
    - name: startVolumes
      expression: >-
        has(object.spec.volumes) ? object.spec.volumes.filter(v, has(v.configMap)).map(v, v.name) : []
  validations:
    - expression: >-
        has(object.spec.runtimeClassName) && object.spec.runtimeClassName == {{ $vm | quote }}
      message: {{ printf "a Pod in the docker namespace runs only under RuntimeClass %s (worker.vm.runtimeClassName)" $vm | quote }}
    - expression: >-
        has(object.metadata.labels)
        && 'app.kubernetes.io/part-of' in object.metadata.labels
        && object.metadata.labels['app.kubernetes.io/part-of'] == 'werft'
        && 'app.kubernetes.io/component' in object.metadata.labels
        && object.metadata.labels['app.kubernetes.io/component'] == 'worker'
        && 'werft.installation' in object.metadata.labels
        && object.metadata.labels['werft.installation'] == {{ $installation | quote }}
      message: a Pod in the docker namespace carries the worker labels, so the worker NetworkPolicy holds it
    - expression: >-
        !(has(object.spec.hostNetwork) && object.spec.hostNetwork)
        && !(has(object.spec.hostPID) && object.spec.hostPID)
        && !(has(object.spec.hostIPC) && object.spec.hostIPC)
        && variables.containers.all(c, !has(c.ports) || c.ports.all(p, !has(p.hostPort) || p.hostPort == 0))
      message: a Pod in the docker namespace takes no host network, PID, IPC or port
    - expression: >-
        (!has(object.spec.volumes) || object.spec.volumes.all(v, has(v.persistentVolumeClaim) || has(v.ephemeral) || has(v.emptyDir)
          || v.name in variables.enrollVolumes
          || (has(v.configMap) && v.configMap.name == {{ $start | quote }} && !has(v.configMap.items))))
        && variables.containers.all(c, c.name == 'worker' || !has(c.volumeMounts) || c.volumeMounts.all(m, !(m.name in variables.enrollVolumes)))
        && variables.containers.all(c, !has(c.volumeDevices))
      message: {{ printf "a Pod in the docker namespace mounts only PVCs, ephemeral volumes, emptyDir, ConfigMap %s whole and, in the worker container alone, the token it registers with, and no device" $start | quote }}
    # The start script checks for a VM before dockerd runs as root: no other
    # command, script, mount over it or path it reads from the env.
    - expression: >-
        variables.containers.all(c, c.name == 'docker' || !has(c.volumeMounts) || c.volumeMounts.all(m, !(m.name in variables.startVolumes)))
        && object.spec.containers.filter(c, c.name == 'docker').all(c, has(c.volumeMounts)
          && c.volumeMounts.exists(m, m.name in variables.startVolumes)
          && c.volumeMounts.all(m, m.mountPath in ['/run/docker-sock', '/disk', '/workspace', {{ $startDir | quote }}]
            && (m.name in variables.startVolumes) == (m.mountPath == {{ $startDir | quote }})
            && (!(m.name in variables.startVolumes) || (has(m.readOnly) && m.readOnly && !has(m.subPath) && !has(m.subPathExpr)))))
      message: {{ printf "only the docker container mounts its start script, read-only and whole at %s, beside its socket, disk and the workspace alone" $startDir | quote }}
    - expression: >-
        object.spec.containers.filter(c, c.name == 'docker').all(c, has(c.command) && c.command == {{ toJson $command }}
          && (!has(c.args) || size(c.args) == 0))
      message: {{ printf "the docker container's command is %s, with no args" (toJson $command) | quote }}
    - expression: >-
        variables.containers.all(c, !has(c.lifecycle) && !has(c.livenessProbe) && !has(c.readinessProbe) && !has(c.startupProbe))
      message: a Pod in the docker namespace runs no lifecycle hook or probe
    - expression: >-
        object.spec.containers.filter(c, c.name == 'docker').all(c, !has(c.envFrom)
          && (!has(c.env) || c.env.all(e, !has(e.valueFrom)
            && (e.name in ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy']
              || (e.name == 'WERFT_DOCKER_SOCKET_GID' && has(e.value) && e.value.matches('^[0-9]+$'))))))
        && object.spec.containers.filter(c, c.name == 'worker').all(c, !has(c.envFrom)
          && (!has(c.env) || c.env.all(e, e.name != 'DOCKER_HOST' || (has(e.value) && e.value == 'unix:///run/docker-sock/docker.sock'))))
      message: the docker container is told only the proxy and its socket's group, and the worker's DOCKER_HOST is that socket
    # Named by what it allows: a device plugin's resource or a DRA claim of
    # any name is a host device.
    - expression: >-
        !has(object.spec.resourceClaims)
        && variables.containers.all(c, !has(c.resources) || (!has(c.resources.claims)
          && (!has(c.resources.requests) || c.resources.requests.all(r, r in ['cpu', 'memory', 'ephemeral-storage']))
          && (!has(c.resources.limits) || c.resources.limits.all(r, r in ['cpu', 'memory', 'ephemeral-storage']))))
      message: a Pod in the docker namespace asks for cpu, memory and ephemeral-storage only, and claims no device
    - expression: >-
        !has(object.spec.ephemeralContainers) || size(object.spec.ephemeralContainers) == 0
      message: a Pod in the docker namespace takes no ephemeral container
    - expression: >-
        object.spec.containers.all(c, c.name == 'docker' || !({{ $privileged }}))
        && (!has(object.spec.initContainers) || object.spec.initContainers.all(c, !({{ $privileged }})))
      message: in the docker namespace only the container named docker is privileged
    - expression: >-
        size(object.spec.containers) == 2 && object.spec.containers.all(c, c.name in ['worker', 'docker'])
      message: a Pod in the docker namespace has two containers, worker and docker
    # Each container's own profile: the Pod's says nothing of one that has none.
    - expression: >-
        object.spec.containers.filter(c, c.name == 'docker').all(c, has(c.securityContext)
          && has(c.securityContext.seccompProfile) && c.securityContext.seccompProfile.type == 'Unconfined')
        && object.spec.containers.filter(c, c.name == 'worker').all(c, has(c.securityContext)
          && has(c.securityContext.seccompProfile) && c.securityContext.seccompProfile.type == 'RuntimeDefault')
      message: in the docker namespace the worker container names the seccomp profile RuntimeDefault and the docker container Unconfined
    # One init container makes the docker disk's image file, as the worker:
    # the worker's image, rights and no network values, the disk alone.
    - expression: >-
        has(object.spec.initContainers) && size(object.spec.initContainers) == 1
        && object.spec.initContainers.all(c, c.name == 'docker-disk' && !has(c.restartPolicy)
          && object.spec.containers.exists(w, w.name == 'worker' && w.image == c.image)
          && has(c.command) && c.command == {{ toJson $diskCommand }}
          && (!has(c.args) || size(c.args) == 0)
          && !has(c.envFrom) && has(c.env) && size(c.env) == 1
          && c.env.all(e, e.name == 'WERFT_DOCKER_DISK_BYTES' && !has(e.valueFrom) && has(e.value) && e.value.matches('^[0-9]+$'))
          && has(c.volumeMounts) && size(c.volumeMounts) == 1
          && c.volumeMounts.all(m, m.name == 'docker-disk' && m.mountPath == '/disk' && !has(m.subPath) && !has(m.subPathExpr))
          && has(c.securityContext)
          && has(c.securityContext.privileged) && !c.securityContext.privileged
          && has(c.securityContext.allowPrivilegeEscalation) && !c.securityContext.allowPrivilegeEscalation
          && has(c.securityContext.runAsNonRoot) && c.securityContext.runAsNonRoot
          && has(c.securityContext.readOnlyRootFilesystem) && c.securityContext.readOnlyRootFilesystem
          && has(c.securityContext.capabilities) && has(c.securityContext.capabilities.drop)
          && 'ALL' in c.securityContext.capabilities.drop && !has(c.securityContext.capabilities.add)
          && has(c.securityContext.seccompProfile) && c.securityContext.seccompProfile.type == 'RuntimeDefault')
      message: a Pod in the docker namespace has one init container, docker-disk, running the scheduler's disk command on the worker's image with the worker's rights, its disk size and the docker disk alone
    - expression: >-
        object.spec.containers.filter(c, c.name == 'worker').all(c, has(c.securityContext)
          && has(c.securityContext.privileged) && !c.securityContext.privileged
          && has(c.securityContext.allowPrivilegeEscalation) && !c.securityContext.allowPrivilegeEscalation
          && has(c.securityContext.runAsNonRoot) && c.securityContext.runAsNonRoot
          && has(c.securityContext.capabilities) && has(c.securityContext.capabilities.drop)
          && 'ALL' in c.securityContext.capabilities.drop)
      message: the worker container in the docker namespace is not privileged, does not escalate, runs as non-root and drops ALL capabilities
    - expression: >-
        has(object.spec.automountServiceAccountToken) && !object.spec.automountServiceAccountToken
        && has(object.spec.serviceAccountName) && object.spec.serviceAccountName == {{ printf "%s-worker" (include "ap.fullname" .) | quote }}
      message: {{ printf "a Pod in the docker namespace runs as %s-worker and mounts no default ServiceAccount token" (include "ap.fullname" .) | quote }}
    {{- if $docker.current }}
    - expression: >-
        object.spec.containers.filter(c, c.name == 'docker').all(c, c.image == {{ include "ap.dockerImage" . | quote }})
      message: {{ printf "the docker container runs %s (worker.vm.docker.image) alone" (include "ap.dockerImage" .) | quote }}
    {{- else }}
    # Docker is off: the namespace it left names no image, so none is let in.
    - expression: >-
        object.spec.containers.all(c, c.name != 'docker')
      message: worker.vm.docker is off, so no Pod runs a docker container
    {{- end }}
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: {{ $dockerPods }}
  labels:
    {{- include "ap.labels" (dict "root" . "component" "worker") | nindent 4 }}
  annotations:
    helm.sh/resource-policy: keep
spec:
  policyName: {{ $dockerPods }}
  validationActions: [Deny]
  matchResources:
    namespaceSelector:
      matchExpressions:
        - key: kubernetes.io/metadata.name
          operator: In
          values: {{ toJson $dockerNamespaces }}
---
# No privileged container in a worker namespace: the scheduler makes none
# there, so a docker slot starts only in a docker namespace, on the VM.
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: {{ $noPrivileged }}
  labels:
    {{- include "ap.labels" (dict "root" . "component" "worker") | nindent 4 }}
  annotations:
    helm.sh/resource-policy: keep
spec:
  failurePolicy: Fail
  matchConstraints:
    {{- toYaml $match | nindent 4 }}
  validations:
    - expression: >-
        (object.spec.containers
          + (has(object.spec.initContainers) ? object.spec.initContainers : [])
          + (has(object.spec.ephemeralContainers) ? object.spec.ephemeralContainers : []))
        .all(c, !({{ $privileged }}))
      message: {{ printf "a worker namespace takes no privileged container; docker sessions run in %s" (join ", " $dockerNamespaces) | quote }}
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: {{ $noPrivileged }}
  labels:
    {{- include "ap.labels" (dict "root" . "component" "worker") | nindent 4 }}
  annotations:
    helm.sh/resource-policy: keep
spec:
  policyName: {{ $noPrivileged }}
  validationActions: [Deny]
  matchResources:
    namespaceSelector:
      matchExpressions:
        - key: kubernetes.io/metadata.name
          operator: In
          values: {{ toJson $workerNamespaces }}
    {{- if has .Release.Namespace $workerNamespaces }}
    # Workers in the release namespace (an install from before the worker
    # namespace): only theirs, so the api, the database and the rest there
    # are not held to it.
    objectSelector:
      matchLabels:
        app.kubernetes.io/part-of: werft
        app.kubernetes.io/component: worker
        werft.installation: {{ $installation | quote }}
    {{- end }}
{{- end -}}

{{/*
A hash of the docker rules as drawn (the policies above and the docker
namespace's worker NetworkPolicy), for the scheduler: rules redrawn change
it, so docker Pods are replaced and their gate is checked again.
*/}}
{{- define "ap.dockerPolicyDigest" -}}
{{- $docker := include "ap.dockerNamespaces" . | fromJson -}}
{{- print (include "ap.dockerPolicies" .) (include "ap.workerNetworkPolicy" (dict "root" . "namespace" $docker.current "docker" true)) | sha256sum -}}
{{- end -}}
