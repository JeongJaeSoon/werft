{{- define "ap.fullname" -}}
{{- if contains .Chart.Name .Release.Name -}}
{{- .Release.Name | trunc 50 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 50 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{/*
A worker PriorityClass, `kind` person or background. Cluster-scoped: named
for the namespace and fullname both, hashed apart as the node reader is.
*/}}
{{- define "ap.workerPriorityClass" -}}
{{- $fullname := include "ap.fullname" .root -}}
{{- printf "%s-worker-%s-%s" $fullname .kind (printf "%s/%s" .root.Release.Namespace $fullname | sha256sum | trunc 10) -}}
{{- end -}}

{{/* Labels every resource carries; `component` names the workload. */}}
{{- define "ap.labels" -}}
{{ include "ap.selectorLabels" . }}
app.kubernetes.io/part-of: werft
app.kubernetes.io/managed-by: {{ .root.Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .root.Chart.Name .root.Chart.Version }}
{{- end -}}

{{- define "ap.selectorLabels" -}}
app.kubernetes.io/name: {{ .root.Chart.Name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{/*
Pod template labels that keep a service mesh out of a Pod. The worker
NetworkPolicy shuts a sidecar off from the mesh control plane and DNS, so an
injected one never gets its configuration, and a classic sidecar keeps a Job or
CronJob Pod running after its work ends. The egress proxy stays outside so the
address it binds a token to is the worker's own. Pod labels win over the
namespace's injection setting. Not for selectors.
*/}}
{{- define "ap.meshExcludedLabels" -}}
sidecar.istio.io/inject: "false"
istio.io/dataplane-mode: none
{{- end -}}

{{/*
<registry>/<repository>@<digest>, or a failed render: the scheduler's
kubernetes backend refuses a bare tag, and so does this chart for every image.
*/}}
{{- define "ap.image" -}}
{{- include "ap.imageRef" (dict "root" .root "label" (printf "images.%s" .name) "image" (index .root.Values.images .name)) -}}
{{- end -}}

{{/*
Fails on codexSandbox values that still ask for the Codex seccomp profile: the
chart installs it no more, and a silent render would drop the installer
without a word. provider: disabled, the earlier default, and the rest of that
block are taken, so values copied from an earlier chart still render. The keys
an earlier chart already refused are checked first: beside them only deleting
the whole block helps, so each message's advice is enough on its own.
*/}}
{{- define "ap.removedCodexSandboxValues" -}}
{{- $sandbox := .Values.codexSandbox -}}
{{- $gone := "is removed with the Codex engine: delete codexSandbox from the values, then upgrade" -}}
{{- $fix := "is removed with the Codex engine: delete codexSandbox from the values, or set codexSandbox.provider: disabled, then upgrade" -}}
{{- if $sandbox -}}
{{- if not (kindIs "map" $sandbox) -}}
{{- fail (printf "codexSandbox %s" $gone) -}}
{{- end -}}
{{- if hasKey $sandbox "localhostProfile" -}}
{{- fail (printf "codexSandbox.localhostProfile %s" $gone) -}}
{{- end -}}
{{- if and (kindIs "map" $sandbox.installer) (hasKey $sandbox.installer "enabled") -}}
{{- fail (printf "codexSandbox.installer.enabled %s" $gone) -}}
{{- end -}}
{{- if and (hasKey $sandbox "provider") (ne (toString $sandbox.provider) "disabled") -}}
{{- fail (printf "codexSandbox.provider %s %s" (toString $sandbox.provider) $fix) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "ap.imageRef" -}}
{{- $image := .image -}}
{{- $repository := required (printf "%s.repository is required" .label) $image.repository -}}
{{- if regexMatch "@|:[^/]+$" $repository -}}
{{- fail (printf "%s.repository must not carry a tag or digest (got %q); set %s.digest" .label $repository .label) -}}
{{- end -}}
{{- if not (regexMatch "^sha256:[0-9a-f]{64}$" (toString $image.digest)) -}}
{{- fail (printf "%s.digest must be sha256:<64 hex> (got %q): every image is pinned by digest" .label (toString $image.digest)) -}}
{{- end -}}
{{- $registry := .root.Values.images.registry | trimSuffix "/" -}}
{{- if $registry -}}
{{- printf "%s/%s@%s" $registry $repository $image.digest -}}
{{- else -}}
{{- printf "%s@%s" $repository $image.digest -}}
{{- end -}}
{{- end -}}

{{- define "ap.installationId" -}}
{{- $id := toString .Values.installationId -}}
{{- if not (regexMatch "^[A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?$" $id) -}}
{{- fail (printf "installationId must be a Kubernetes label value (got %q)" $id) -}}
{{- end -}}
{{- $id -}}
{{- end -}}

{{/*
Where worker Pods, their start-value Secrets and workspace PVCs go, as JSON:
{"current": <namespace>, "previous": <namespace or "">}. The scheduler as
deployed carries the answer (EXECUTION_K8S_NAMESPACE), so an upgrade keeps
it; one deployed without it ran its workers in the release namespace.
With no scheduler deployed, a new install (lookup answers, and the release
namespace holds no worker or workspace of this installation; a first install
that failed and is run again counts) gets a namespace of its own. Under
`helm template`, a client dry run or a GitOps tool that renders so, lookup
reads nothing, and an existing install there must not move by itself.
"previous" is the namespace the deployed
scheduler used, kept while it still holds this installation's workers or
workspaces, so the sessions running there end there.
*/}}
{{- define "ap.workerNamespaces" -}}
{{- $release := .Release.Namespace }}
{{- $deployed := "" }}
{{- $deployedPrevious := "" }}
{{- $found := lookup "apps/v1" "Deployment" $release (printf "%s-scheduler" (include "ap.fullname" .)) }}
{{- if $found }}
{{- $deployed = $release }}
{{- range $found.spec.template.spec.containers }}
{{- if eq .name "scheduler" }}
{{- range .env }}
{{- if eq .name "EXECUTION_K8S_NAMESPACE" }}{{ $deployed = .value | default $release }}{{ end }}
{{- if eq .name "EXECUTION_K8S_PREVIOUS_NAMESPACE" }}{{ $deployedPrevious = .value | default "" }}{{ end }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}
{{- $current := .Values.worker.namespace.name | default "" }}
{{- if not $current }}
{{- $current = $release }}
{{- if $deployed }}
{{- $current = $deployed }}
{{- else if lookup "v1" "ServiceAccount" $release "default" }}
{{- if not (include "ap.holdsWorkers" (dict "root" . "namespace" $release)) }}
{{- $current = printf "%s-workers" $release | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}
{{- if not (regexMatch "^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$" $current) }}
{{- fail (printf "worker.namespace.name must be a namespace name (got %q)" $current) }}
{{- end }}
{{- $held := "" }}
{{- if and $deployedPrevious (ne $deployedPrevious $current) }}
{{- $held = include "ap.holdsWorkers" (dict "root" . "namespace" $deployedPrevious) }}
{{- end }}
{{- $previous := "" }}
{{- if and $deployed (ne $deployed $current) }}
{{- if $held }}
{{- fail (printf "worker.namespace.name: workers are still moving out of %s into %s; a move to %s waits until none is left there (the Kubernetes upgrade page of the docs site)" $deployedPrevious $deployed $current) }}
{{- end }}
{{- $previous = $deployed }}
{{- else if $held }}
{{- $previous = $deployedPrevious }}
{{- end }}
{{- dict "current" $current "previous" $previous | toJson }}
{{- end -}}

{{/*
The pod-security.kubernetes.io/* labels of the worker namespace the chart
makes, as JSON {"labels": {...}, "read": <the release namespace was read>}:
the release namespace's, under which the workers ran before they had a
namespace of their own, then worker.namespace.podSecurity over them.
*/}}
{{- define "ap.workerPodSecurity" -}}
{{- $prefix := "pod-security.kubernetes.io/" }}
{{- $release := lookup "v1" "Namespace" "" .Release.Namespace }}
{{- $labels := dict }}
{{- range $key, $value := dig "metadata" "labels" dict $release }}
{{- if hasPrefix $prefix $key }}{{ $_ := set $labels $key $value }}{{ end }}
{{- end }}
{{- range $key, $value := .Values.worker.namespace.podSecurity }}
{{- $_ := set $labels (printf "%s%s" $prefix $key) (toString $value) }}
{{- end }}
{{- dict "labels" $labels "read" (not (empty $release)) | toJson }}
{{- end -}}

{{- define "ap.workerPodSecurityUnread" -}}
The release namespace was not read, so no pod-security.kubernetes.io label of it is on the worker namespace {{ (include "ap.workerNamespaces" . | fromJson).current }}: label that namespace as the release namespace is, or set worker.namespace.podSecurity.
{{- end -}}

{{/* A peer's namespaceSelector for .to, seen from .from; none within one namespace. */}}
{{- define "ap.namespaceSelector" -}}
{{- if ne .from .to -}}
namespaceSelector:
  matchLabels:
    kubernetes.io/metadata.name: {{ .to }}
{{- end -}}
{{- end -}}

{{/* The worker NetworkPolicy in .namespace; a .docker one reaches the api through the proxy alone. */}}
{{- define "ap.workerNetworkPolicy" -}}
{{- $namespace := .namespace -}}
{{- $release := .root.Release.Namespace -}}
{{- with .root -}}
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ include "ap.fullname" . }}-worker
  {{- if ne $namespace $release }}
  namespace: {{ $namespace }}
  {{- end }}
  labels:
    {{- include "ap.labels" (dict "root" . "component" "worker") | nindent 4 }}
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/part-of: werft
      app.kubernetes.io/component: worker
      werft.installation: {{ include "ap.installationId" . | quote }}
  policyTypes: [Ingress, Egress]
  ingress: []
  egress:
    - to:
        - podSelector:
            matchLabels:
              {{- include "ap.selectorLabels" (dict "root" . "component" "egress-proxy") | nindent 14 }}
          {{- with include "ap.namespaceSelector" (dict "from" $namespace "to" $release) }}{{ . | nindent 10 }}{{ end }}
      ports:
        - {protocol: TCP, port: 3128}
        - {protocol: TCP, port: 3129}
    {{- if and .Values.networkPolicy.worker.allowDirectGateway (not $.docker) }}
    - to:
        - podSelector:
            matchLabels:
              {{- include "ap.selectorLabels" (dict "root" . "component" "api") | nindent 14 }}
          {{- with include "ap.namespaceSelector" (dict "from" $namespace "to" $release) }}{{ . | nindent 10 }}{{ end }}
      ports:
        - {protocol: TCP, port: 3200}
    {{- end }}
{{- end }}
{{- end -}}

{{/* NetworkPolicy peers for the worker Pods, in each worker namespace (ap.workerNamespaces) and the .docker ones when given. */}}
{{- define "ap.workerPeers" -}}
{{- range $namespace := compact (concat (list $.workers.current $.workers.previous) (default list $.docker)) }}
- podSelector:
    matchLabels:
      app.kubernetes.io/part-of: werft
      app.kubernetes.io/component: worker
      werft.installation: {{ $.installation | quote }}
  {{- with include "ap.namespaceSelector" (dict "from" $.release "to" $namespace) }}{{ . | nindent 2 }}{{ end }}
{{- end }}
{{- end -}}

{{/*
Non-empty while .namespace holds a worker Pod or a workspace PVC of this
installation. A Pod counts only if a launch made it: the isolation check's
Pod has the worker labels too, and stays behind in a namespace workers left.
*/}}
{{- define "ap.holdsWorkers" -}}
{{- $installation := include "ap.installationId" .root }}
{{- $namespace := .namespace }}
{{- range $kind := list "Pod" "PersistentVolumeClaim" }}
{{- $component := ternary "worker" "workspace" (eq $kind "Pod") }}
{{- range (lookup "v1" $kind $namespace "").items }}
{{- $labels := .metadata.labels | default dict }}
{{- $launched := or (ne $kind "Pod") (hasKey $labels "werft.session-execution-id") }}
{{- if and $launched (eq (get $labels "app.kubernetes.io/part-of") "werft") (eq (get $labels "app.kubernetes.io/component") $component) (eq (get $labels "werft.installation") $installation) }}held{{ end }}
{{- end }}
{{- end }}
{{- end -}}

{{/*
Where the isolation check runs and what it dials, as JSON: {"namespace",
"proxy": <host>:<port>, "closed": [<what>=<host>:<port>, ...], "handoff"}.
The hosts are the kubelet's Service variables, filled when a Pod starts. In a
worker namespace of its own the kubelet gives that Pod none of the release's
Services, so "handoff" is true: the isolation-check-targets hook, a Pod in the
release namespace, is given these same variables and hands the addresses over
in a ConfigMap of that namespace, which the check reads. Nothing is read from
the cluster at render, so an install, an upgrade, helm template and a GitOps
render all take one way.
*/}}
{{- define "ap.isolationCheckTargets" -}}
{{- $release := .Release.Namespace }}
{{- $namespace := (include "ap.workerNamespaces" . | fromJson).current }}
{{- $api := include "ap.apiHost" . }}
{{- $targets := list (list "proxy" (include "ap.proxyHost" .) 3128) (list "api" $api 3000) (list "authorizer" (printf "%s-authorizer" $api) 3100) }}
{{- if not .Values.networkPolicy.worker.allowDirectGateway }}
{{- $targets = append $targets (list "internal" (include "ap.apiInternalHost" .) 3200) }}
{{- end }}
{{- $proxy := "" }}
{{- $closed := list }}
{{- range $targets }}
{{- $service := index . 1 }}
{{- $host := printf "$(%s_SERVICE_HOST)" ($service | upper | replace "-" "_") }}
{{- $address := printf "%s:%v" $host (index . 2) }}
{{- if eq (index . 0) "proxy" }}
{{- $proxy = $address }}
{{- else }}
{{- $closed = append $closed (printf "%s=%s" (index . 0) $address) }}
{{- end }}
{{- end }}
{{- dict "namespace" $namespace "proxy" $proxy "closed" $closed "handoff" (ne $namespace $release) | toJson }}
{{- end -}}

{{/*
The ConfigMap the isolation-check-targets hook fills, and the hook's own
resources, all by this name. The suffix is 18 characters, under the 21 of
cut-turn-retry-since, the longest hook name, so no fullname that installs today
stops installing: a Job's name, with the label the Job controller puts on its
Pods, must not pass 63 bytes.
*/}}
{{- define "ap.isolationCheckTargetsName" -}}
{{- printf "%s-isolation-handoff" (include "ap.fullname" .) -}}
{{- end -}}

{{- define "ap.podSecurityContext" -}}
runAsNonRoot: true
runAsUser: 1000
runAsGroup: 1000
fsGroup: 1000
seccompProfile:
  type: RuntimeDefault
{{- end -}}

{{- define "ap.containerSecurityContext" -}}
runAsNonRoot: true
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop: [ALL]
seccompProfile:
  type: RuntimeDefault
{{- end -}}

{{- define "ap.imagePullSecrets" -}}
{{- with .Values.images.pullSecrets }}
imagePullSecrets:
{{- range . }}
  - name: {{ . }}
{{- end }}
{{- end }}
{{- end -}}

{{/*
"true" when worker.userNamespace is on, nothing when off, a failed render for
anything but a boolean: a template `if` reads the text "false" or "no" as on,
the opposite of what its writer meant. The scheduler and the isolation check
both ask here, so they cannot disagree.
*/}}
{{- define "ap.workerUserNamespace" -}}
{{- $value := .Values.worker.userNamespace -}}
{{- if not (kindIs "bool" $value) -}}
{{- fail (printf "worker.userNamespace must be true or false (got %q)" (toString $value)) -}}
{{- end -}}
{{- if $value -}}true{{- end -}}
{{- end -}}

{{/*
The RuntimeClass names of the standard and the highest worker level, as the
scheduler reads them: surrounding whitespace is dropped, and a value that is
blank after that is unset. A name left after that must be a Kubernetes object
name, the scheduler's own test: Go's trim keeps some characters JavaScript's
drops (U+FEFF), so without it the two would read one value as two names. Both
levels under one name is refused, since the installation would then have no
second fence.
*/}}
{{- define "ap.workerRuntimeClasses" -}}
{{- $standard := default "" .Values.worker.runtimeClassName | toString | trim -}}
{{- $vmValues := default (dict) .Values.worker.vm -}}
{{- if not (kindIs "map" $vmValues) -}}
{{- fail (printf "worker.vm is a map, not %q: name the highest level's RuntimeClass as worker.vm.runtimeClassName" (toString $vmValues)) -}}
{{- end -}}
{{- $vm := default "" $vmValues.runtimeClassName | toString | trim -}}
{{- range $key, $name := dict "worker.runtimeClassName" $standard "worker.vm.runtimeClassName" $vm -}}
{{- if and $name (or (gt (len $name) 253) (not (regexMatch `^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$` $name))) -}}
{{- fail (printf "%s %q is not a Kubernetes object name: name a RuntimeClass of the cluster (lowercase letters, digits, '-' and '.', at most 253 characters), or leave it empty" $key $name) -}}
{{- end -}}
{{- end -}}
{{- if and $vm (eq $vm $standard) -}}
{{- fail (printf "worker.vm.runtimeClassName must differ from worker.runtimeClassName (both are %q): leave worker.vm.runtimeClassName empty, or name another RuntimeClass there" $vm) -}}
{{- end -}}
{{- dict "standard" $standard "vm" $vm | toJson -}}
{{- end -}}

{{/*
The docker sessions' namespaces, as JSON {"current": <namespace or "">,
"previous": <namespace or "">}. "current" is set while
worker.vm.docker.enabled is on. Docker runs as root in a privileged slot of a
Pod that only the highest level's VM may hold, so the render fails without
what fences it there: that RuntimeClass, NetworkPolicy,
ValidatingAdmissionPolicy (Kubernetes 1.30), and a namespace of its own. The
RuntimeClass is looked up only where lookup answers; under `helm template`
NOTES says so.
"previous" is the one the deployed scheduler used that docker no longer uses
(turned off, or renamed). It stays drawn, labelled restricted and still under
the rules, so no namespace is left labelled privileged without them; it goes
at the first upgrade that finds no worker or workspace there. The scheduler
carries both, as it does the worker namespaces; under `helm template` nothing
is read, so there an old name is not drawn.
*/}}
{{- define "ap.dockerNamespaces" -}}
{{- $vm := (include "ap.workerRuntimeClasses" . | fromJson).vm -}}
{{- $docker := dig "docker" dict (default dict .Values.worker.vm) -}}
{{- $enabled := dig "enabled" false $docker -}}
{{- if not (kindIs "bool" $enabled) -}}
{{- fail (printf "worker.vm.docker.enabled must be true or false (got %q)" (toString $enabled)) -}}
{{- end -}}
{{- $deployed := "" -}}
{{- $deployedPrevious := "" -}}
{{- $found := lookup "apps/v1" "Deployment" .Release.Namespace (printf "%s-scheduler" (include "ap.fullname" .)) -}}
{{- range ($found | default dict | dig "spec" "template" "spec" "containers" list) -}}
{{- if eq .name "scheduler" -}}
{{- range .env -}}
{{- if eq .name "EXECUTION_K8S_DOCKER_NAMESPACE" }}{{ $deployed = .value | default "" }}{{ end -}}
{{- if eq .name "EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE" }}{{ $deployedPrevious = .value | default "" }}{{ end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- $current := "" -}}
{{- if $enabled -}}
{{- if not $vm -}}
{{- fail "worker.vm.docker.enabled needs worker.vm.runtimeClassName: docker sessions run only in the highest level's VM (Kata); name its RuntimeClass first" -}}
{{- end -}}
{{- if not .Values.networkPolicy.enabled -}}
{{- fail "worker.vm.docker.enabled needs networkPolicy.enabled: docker runs as root in its VM, and only the worker NetworkPolicy keeps it to the egress proxy" -}}
{{- end -}}
{{- if not (semverCompare ">=1.30.0-0" .Capabilities.KubeVersion.Version) -}}
{{- fail (printf "worker.vm.docker.enabled needs Kubernetes 1.30 or newer (got %s): the rules that keep privileged Pods to the VM are ValidatingAdmissionPolicies" .Capabilities.KubeVersion.Version) -}}
{{- end -}}
{{- $workers := include "ap.workerNamespaces" . | fromJson -}}
{{- $name := dig "namespace" "name" "" $docker | default (printf "%s-docker" .Release.Namespace | trunc 63 | trimSuffix "-") -}}
{{- if not (regexMatch "^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$" $name) -}}
{{- fail (printf "worker.vm.docker.namespace.name must be a namespace name (got %q)" $name) -}}
{{- end -}}
{{- if has $name (list .Release.Namespace $workers.current $workers.previous) -}}
{{- fail (printf "worker.vm.docker.namespace.name %q must be a namespace of its own, not the release's or a worker namespace: the rules there take privileged Pods only on the VM" $name) -}}
{{- end -}}
{{- if and (lookup "v1" "ServiceAccount" .Release.Namespace "default") (not (lookup "node.k8s.io/v1" "RuntimeClass" "" $vm)) -}}
{{- fail (printf "worker.vm.docker.enabled: the cluster has no RuntimeClass %q (worker.vm.runtimeClassName)" $vm) -}}
{{- end -}}
{{- $current = $name -}}
{{- end -}}
{{- $held := "" -}}
{{- if and $deployedPrevious (ne $deployedPrevious $current) -}}
{{- $held = include "ap.holdsWorkers" (dict "root" . "namespace" $deployedPrevious) -}}
{{- end -}}
{{- $previous := "" -}}
{{- if and $deployed (ne $deployed $current) -}}
{{- if $held -}}
{{- fail (printf "worker.vm.docker: docker sessions are still leaving %s, and %s is under the docker rules too; turning docker off or renaming its namespace again waits until none is left in %s" $deployedPrevious $deployed $deployedPrevious) -}}
{{- end -}}
{{- $previous = $deployed -}}
{{- else if $held -}}
{{- $previous = $deployedPrevious -}}
{{- end -}}
{{- dict "current" $current "previous" $previous | toJson -}}
{{- end -}}

{{/* The docker slot's image, pinned by digest: the one image the docker namespace runs privileged. */}}
{{- define "ap.dockerImage" -}}
{{- $image := dig "docker" "image" "" (default dict .Values.worker.vm) | default "docker:29.10.2-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c" | toString | trim -}}
{{- if not (regexMatch "^[^@[:space:]]+@sha256:[a-f0-9]{64}$" $image) -}}
{{- fail (printf "worker.vm.docker.image must name an image by digest, <image>@sha256:<64 hex digits> (got %q)" $image) -}}
{{- end -}}
{{- $image -}}
{{- end -}}

{{/*
The ConfigMap of the docker slot's start script (files/docker-start.sh), in
the docker namespace: immutable and named for its content, so a changed
script is another name, which changes the docker rules and the docker Pods'
isolation stamp.
*/}}
{{- define "ap.dockerStartConfigMap" -}}
{{- printf "%s-docker-start-%s" (include "ap.fullname" .) (.Files.Get "files/docker-start.sh" | sha256sum | trunc 16) -}}
{{- end -}}

{{/*
worker.lowestIsolation as one of the three levels; anything else fails the
render, since a typo would otherwise launch workers below what was meant.
*/}}
{{- define "ap.workerLowestIsolation" -}}
{{- $value := default "reduced" .Values.worker.lowestIsolation | toString | trim -}}
{{- if not (has $value (list "reduced" "standard" "highest")) -}}
{{- fail (printf "worker.lowestIsolation must be reduced, standard or highest (got %q)" $value) -}}
{{- end -}}
{{- $value -}}
{{- end -}}

{{/*
The RuntimeClass names of the standard and the highest worker level, and the
lowest level, as env entries: the scheduler names the classes on the worker
Pods it makes and plans no launch below the lowest level, and the api reads
which levels the installation has. An unset name, or the lowest level left at
reduced, adds no entry.
*/}}
{{- define "ap.workerRuntimeClassEnv" -}}
{{- $names := include "ap.workerRuntimeClasses" . | fromJson }}
{{- with $names.standard }}
- name: EXECUTION_K8S_WORKER_RUNTIME_CLASS
  value: {{ . | quote }}
{{- end }}
{{- with $names.vm }}
- name: EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS
  value: {{ . | quote }}
{{- end }}
{{- $lowest := include "ap.workerLowestIsolation" . }}
{{- if ne $lowest "reduced" }}
- name: EXECUTION_WORKER_LOWEST_ISOLATION
  value: {{ $lowest | quote }}
{{- end }}
{{- end -}}

{{/*
Which isolation checks this installation runs, for the scheduler, which stores
their results, and the api, which shows them: the check Job's name, and the
docker sessions' namespace while docker is on.
*/}}
{{- define "ap.isolationResultsEnv" -}}
{{- if .Values.scheduler.enabled }}
{{- if .Values.isolationCheck.enabled }}
- name: EXECUTION_K8S_ISOLATION_CHECK_JOB
  value: {{ include "ap.fullname" . }}-isolation-check
{{- end }}
{{- with (include "ap.dockerNamespaces" . | fromJson).current }}
- name: EXECUTION_K8S_DOCKER_NAMESPACE
  value: {{ . | quote }}
{{- end }}
{{- end }}
{{- end -}}

{{- define "ap.secretEnv" -}}
- name: {{ .key | quote }}
  valueFrom:
    secretKeyRef:
      name: {{ .root.Values.secrets.name }}
      key: {{ .key | quote }}
{{- end -}}

{{/* The apps' connection: role werft_app, which may read and write rows and nothing more. The Secret's DATABASE_URL, the tables' owner, is for migrate and the upgrade check alone. */}}
{{- define "ap.appDatabaseEnv" -}}
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secrets.name }}
      key: APP_DATABASE_URL
{{- end -}}

{{/* The checkpoint object store settings the api and its object store jobs share. */}}
{{- define "ap.checkpointEnv" -}}
- name: AWS_REGION
  value: {{ .Values.config.aws.region | quote }}
- name: S3_BUCKET
  value: {{ .Values.config.checkpoints.bucket | quote }}
- name: CHECKPOINT_OBJECT_STORE
  value: {{ .Values.config.checkpoints.objectStore | quote }}
- name: CHECKPOINT_OBJECT_PROTECTION
  value: {{ .Values.config.checkpoints.protection | quote }}
- name: CHECKPOINT_OBJECT_ENCRYPTION_CHECK
  value: {{ .Values.config.checkpoints.encryptionCheck | quote }}
- name: CHECKPOINT_OBJECTS_LOST
  value: {{ .Values.config.checkpoints.objectsLost | quote }}
- name: INSTALLATION_PROFILE
  value: {{ .Values.config.installation.profile | quote }}
{{- with .Values.config.aws.endpointUrl }}
- name: AWS_ENDPOINT_URL
  value: {{ . | quote }}
{{- end }}
{{- /* Without them the object store uses the AWS default credential chain
(IRSA). Set in the environment, the keys would also win over the role. */}}
{{- if .Values.secrets.objectStoreKeys }}
{{ include "ap.secretEnv" (dict "root" . "key" "AWS_ACCESS_KEY_ID") }}
{{ include "ap.secretEnv" (dict "root" . "key" "AWS_SECRET_ACCESS_KEY") }}
{{- end }}
{{- end -}}

{{/* Names are quoted: a YAML-quoted key would otherwise render as another name. */}}
{{- define "ap.extraEnv" -}}
{{- range $name, $value := . }}
- name: {{ $name | quote }}
  value: {{ $value | toString | quote }}
{{- end }}
{{- end -}}

{{/*
The settings the console keeps (INSTALLATION_CONFIG in packages/contracts),
by the env names earlier releases read. No role reads them now: the migrate
Job carries one an earlier release set in, once, while it has nothing saved.
Those the contract gives a removedEnv (the eleven carried first, the worker
idle time, the GC age and the three switches) it carries no more, only names
as ignored, for one release more.
*/}}
{{- define "ap.carriedSettingNames" -}}
PENDING_REQUEST_TTL_SEC STORAGE_LIMIT_BYTES SESSION_COST_LIMIT_USD SESSION_TOKEN_LIMIT WORKSPACE_ENFORCE MAX_TURN_SECONDS PROVIDER_MAX_RETRIES SESSION_ARCHIVE_AFTER_DAYS SESSION_ARCHIVE_DRY_RUN EXECUTION_WORKSPACE_STOPPED_TTL_SEC EXECUTION_WORKSPACE_PAUSED_TTL_SEC WORKER_IDLE_TIMEOUT_SEC EXECUTION_WORKSPACE_GC_MIN_AGE_SEC CHECKPOINT_GC_DRY_RUN RECONCILER_DRY_RUN SLACK_ROLE_CLOSE_LINKS SSE_REPLAY_MAX_BYTES TRACE_CONTENT_MODE TRACE_CONTENT_MAX_BYTES TRACE_INGEST_MAX_REQUEST_BYTES TRACE_INGEST_MAX_BYTES_PER_MIN TRACE_MAX_BYTES_PER_TRACE SLACK_ROLE_INPUT_HOLD_SEC SLACK_ROLE_TASK_REPLY_WAIT_SEC PACKAGES_MIN_RELEASE_AGE_DAYS
{{- end -}}

{{/* config.limits as a role reads them: the carried settings left out. */}}
{{- define "ap.limitsEnv" -}}
{{- $carried := splitList " " (include "ap.carriedSettingNames" .) -}}
{{- range $name, $value := .Values.config.limits }}
{{- if not (has $name $carried) }}
- name: {{ $name | quote }}
  value: {{ $value | toString | quote }}
{{- end }}
{{- end }}
{{- end -}}

{{/*
The carried settings where earlier releases took them from, in the order
the reading role's env let win: for the worker limits and the workspace
TTLs the scheduler's (scheduler.extraEnv, then config.limits), for the
workspace GC age the same and then worker.workspace.gcMinAgeSec, for the
worker idle time the same and then worker.idleTimeoutSeconds, for the
Slack link closing and reply wait the slack role's (slack.extraEnv, then
config.limits), for the Slack input hold the same and then
slack.inputHoldSec, for the reconciler dry run reconciler.extraEnv alone,
for the rest the api's (api.extraEnv, then config.limits, then
api.workspaceEnforce), and for the archive settings
sessionArchive.afterDays and dryRun alone, and the checkpoint GC dry run
checkpointGc.dryRun alone, which were all their CronJobs read. Not merge:
it takes a 0 for unset and lets a later source win. An empty TTL, GC age
or idle time stopped the scheduler before, an empty event replay size the
API, and an empty Slack wait the slack role; migrate reads "" as unset, so
it goes as a blank it refuses.
*/}}
{{- define "ap.carriedSettingsEnv" -}}
{{- $apiSources := list (.Values.api.extraEnv | default dict) (.Values.config.limits | default dict) -}}
{{- with .Values.api.workspaceEnforce }}
{{- $apiSources = append $apiSources (dict "WORKSPACE_ENFORCE" .) -}}
{{- end }}
{{- $schedulerSources := list (.Values.scheduler.extraEnv | default dict) (.Values.config.limits | default dict) -}}
{{- $gcAgeSources := $schedulerSources -}}
{{- $workspace := (.Values.worker | default dict).workspace | default dict -}}
{{- if and (hasKey $workspace "gcMinAgeSec") (not (kindIs "invalid" $workspace.gcMinAgeSec)) }}
{{- $gcAgeSources = append $gcAgeSources (dict "EXECUTION_WORKSPACE_GC_MIN_AGE_SEC" $workspace.gcMinAgeSec) -}}
{{- end }}
{{- $idleSources := $schedulerSources -}}
{{- $worker := .Values.worker | default dict -}}
{{- if and (hasKey $worker "idleTimeoutSeconds") (not (kindIs "invalid" $worker.idleTimeoutSeconds)) }}
{{- $idleSources = append $idleSources (dict "WORKER_IDLE_TIMEOUT_SEC" $worker.idleTimeoutSeconds) -}}
{{- end }}
{{- $slackValues := .Values.slack | default dict -}}
{{- $slackSources := list ($slackValues.extraEnv | default dict) (.Values.config.limits | default dict) -}}
{{- $inputHoldSources := $slackSources -}}
{{- if and (hasKey $slackValues "inputHoldSec") (not (kindIs "invalid" $slackValues.inputHoldSec)) }}
{{- $inputHoldSources = append $inputHoldSources (dict "SLACK_ROLE_INPUT_HOLD_SEC" $slackValues.inputHoldSec) -}}
{{- end }}
{{- $reconcilerSources := list ((.Values.reconciler | default dict).extraEnv | default dict) -}}
{{- $checkpointGc := dict -}}
{{- $checkpointGcValues := .Values.checkpointGc | default dict -}}
{{- if and (hasKey $checkpointGcValues "dryRun") (not (kindIs "invalid" $checkpointGcValues.dryRun)) }}
{{- $_ := set $checkpointGc "CHECKPOINT_GC_DRY_RUN" $checkpointGcValues.dryRun -}}
{{- end }}
{{- $archive := dict -}}
{{- $archiveValues := .Values.sessionArchive | default dict -}}
{{- if hasKey $archiveValues "afterDays" }}
{{- $_ := set $archive "SESSION_ARCHIVE_AFTER_DAYS" $archiveValues.afterDays -}}
{{- end }}
{{- if hasKey $archiveValues "dryRun" }}
{{- $_ := set $archive "SESSION_ARCHIVE_DRY_RUN" $archiveValues.dryRun -}}
{{- end }}
{{- range $name := splitList " " (include "ap.carriedSettingNames" .) }}
{{- $sources := $apiSources }}
{{- $ttl := or (hasPrefix "EXECUTION_WORKSPACE_" $name) (eq $name "WORKER_IDLE_TIMEOUT_SEC") }}
{{- if eq $name "EXECUTION_WORKSPACE_GC_MIN_AGE_SEC" }}
{{- $sources = $gcAgeSources }}
{{- else if eq $name "WORKER_IDLE_TIMEOUT_SEC" }}
{{- $sources = $idleSources }}
{{- else if or $ttl (has $name (list "MAX_TURN_SECONDS" "PROVIDER_MAX_RETRIES")) }}
{{- $sources = $schedulerSources }}
{{- else if hasPrefix "SESSION_ARCHIVE_" $name }}
{{- $sources = list $archive }}
{{- else if eq $name "CHECKPOINT_GC_DRY_RUN" }}
{{- $sources = list $checkpointGc }}
{{- else if eq $name "RECONCILER_DRY_RUN" }}
{{- $sources = $reconcilerSources }}
{{- else if eq $name "SLACK_ROLE_INPUT_HOLD_SEC" }}
{{- $sources = $inputHoldSources }}
{{- else if has $name (list "SLACK_ROLE_CLOSE_LINKS" "SLACK_ROLE_TASK_REPLY_WAIT_SEC") }}
{{- $sources = $slackSources }}
{{- end }}
{{- $found := false }}
{{- range $source := $sources }}
{{- if and (not $found) (hasKey $source $name) }}
{{- $found = true }}
{{- $value := index $source $name | toString }}
{{- if and (or $ttl (has $name (list "SSE_REPLAY_MAX_BYTES" "SLACK_ROLE_INPUT_HOLD_SEC" "SLACK_ROLE_TASK_REPLY_WAIT_SEC"))) (eq $value "") }}
{{- $value = " " }}
{{- end }}
- name: {{ $name | quote }}
  value: {{ $value | quote }}
{{- end }}
{{- end }}
{{- end }}
{{- end -}}

{{/*
Fails when a values-named variable is one of the worker image variables:
the upgrade check reads them from images.* and would otherwise judge other
images than the scheduler launches.
*/}}
{{- define "ap.workerEnvReserved" -}}
{{- $names := keys .Values.config.limits -}}
{{- range $key := list "api" "scheduler" "reconciler" "slack" "egressProxy" -}}
{{- $names = concat $names (keys (index $.Values $key).extraEnv) -}}
{{- end -}}
{{- range $name := list "WORKER_IMAGE" "WORKER_IMAGES" "WORKER_IMAGE_PREVIOUS" "WORKER_IMAGE_RUNTIME" "WORKER_IMAGE_PREVIOUS_RUNTIME" -}}
{{- if has $name $names -}}
{{- fail (printf "%s must not be set through extraEnv or config.limits; set images.workers, or images.worker and images.workerPrevious" $name) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Fails when a values-named variable is one the object store reads. The api, its
object store jobs and the scheduler must read one store,
mode and signer, and only ap.checkpointEnv reaches all of them; an extraEnv
reaches one role. Every AWS_ name counts: with no endpoint or keys set, the
SDK reads its own (AWS_ENDPOINT_URL_S3, AWS_ROLE_ARN, AWS_PROFILE, ...).
*/}}
{{- define "ap.checkpointEnvReserved" -}}
{{- $names := keys .Values.config.limits -}}
{{- range $key := list "api" "scheduler" "reconciler" "slack" "egressProxy" "metrics" -}}
{{- $names = concat $names (keys (index $.Values $key).extraEnv) -}}
{{- end -}}
{{- $keys := dict
  "S3_BUCKET" "config.checkpoints.bucket"
  "AWS_REGION" "config.aws.region"
  "AWS_ENDPOINT_URL" "config.aws.endpointUrl"
  "AWS_ACCESS_KEY_ID" "secrets.objectStoreKeys and the Secret's AWS_ACCESS_KEY_ID"
  "AWS_SECRET_ACCESS_KEY" "secrets.objectStoreKeys and the Secret's AWS_SECRET_ACCESS_KEY"
  "CHECKPOINT_OBJECT_STORE" "config.checkpoints.objectStore"
  "CHECKPOINT_OBJECT_PROTECTION" "config.checkpoints.protection"
  "CHECKPOINT_OBJECT_ENCRYPTION_CHECK" "config.checkpoints.encryptionCheck"
  "CHECKPOINT_OBJECTS_LOST" "config.checkpoints.objectsLost"
  "INSTALLATION_PROFILE" "config.installation.profile"
-}}
{{- range $name := sortAlpha $names -}}
{{- if hasKey $keys $name -}}
{{- fail (printf "%s must not be set through extraEnv or config.limits; set %s" $name (get $keys $name)) -}}
{{- else if or (hasPrefix "AWS_" $name) (hasPrefix "CHECKPOINT_OBJECT_" $name) -}}
{{- fail (printf "%s must not be set through extraEnv or config.limits; the api, its object store jobs and the scheduler share one AWS environment, set only from config.aws, config.checkpoints and secrets.objectStoreKeys" $name) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Fails when api.extraEnv, scheduler.extraEnv or config.limits names a variable
the api judges the installation's isolation levels by. The chart hands the api
the scheduler's own RuntimeClass names and no backend; one set for either role
alone (the scheduler's extraEnv comes last in its env, so it wins) would have
the api offer a level no worker runs under.
*/}}
{{- define "ap.isolationEnvReserved" -}}
{{- $names := concat (keys .Values.config.limits) (keys .Values.api.extraEnv) (keys .Values.scheduler.extraEnv) -}}
{{- $keys := dict
  "EXECUTION_BACKEND" "leave it out: the chart's workers run on Kubernetes alone, and the api offers the highest level only when worker.vm.runtimeClassName is set"
  "EXECUTION_K8S_WORKER_RUNTIME_CLASS" "set worker.runtimeClassName"
  "EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS" "set worker.vm.runtimeClassName"
  "EXECUTION_WORKER_LOWEST_ISOLATION" "set worker.lowestIsolation"
  "EXECUTION_K8S_DOCKER_NAMESPACE" "set worker.vm.docker"
  "EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE" "leave it out: the chart carries it while docker sessions leave a namespace"
  "EXECUTION_K8S_DOCKER_POLICY_DIGEST" "leave it out: the chart hashes the docker rules it draws"
  "EXECUTION_K8S_ISOLATION_CHECK_JOB" "set isolationCheck.enabled"
-}}
{{- range $name := sortAlpha $names -}}
{{- if hasKey $keys $name -}}
{{- fail (printf "%s must not be set through api.extraEnv, scheduler.extraEnv or config.limits; %s" $name (get $keys $name)) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Fails on the values that handed the api model and MCP keys by environment or
Secrets Manager, or a bootstrap token: the api reads them nowhere now, and a
silent render would leave a connection without its key, or an operator
waiting on a token that no longer opens anything.
*/}}
{{- define "ap.removedCredentialValues" -}}
{{- if hasKey .Values.secrets "catalogEnv" -}}
{{- fail "secrets.catalogEnv is removed: credentials are entered in the console and kept in the database; enter each key there, then delete secrets.catalogEnv" -}}
{{- end -}}
{{- if hasKey .Values.secrets "bootstrapToken" -}}
{{- fail "secrets.bootstrapToken is removed: the first owner comes from a one-time link the admin bootstrap-owner command writes to a file in the api pod (bun run apps/control-host/src/main.ts admin bootstrap-owner --email <address> --out <file>); delete secrets.bootstrapToken, and BOOTSTRAP_TOKEN from the Secret" -}}
{{- end -}}
{{- if hasKey .Values.config.aws "secretsManagerEndpointUrl" -}}
{{- fail "config.aws.secretsManagerEndpointUrl is removed: the api reads no credential from Secrets Manager; delete it" -}}
{{- end -}}
{{- end -}}

{{/*
/tmp is the only writable path: the root filesystem is read-only. The api
alone has another, for the pushes it holds.
*/}}
{{- define "ap.tmpVolume" -}}
- name: tmp
  emptyDir:
    sizeLimit: 1Gi
{{- end -}}

{{- define "ap.tmpMount" -}}
- name: tmp
  mountPath: /tmp
{{- end -}}

{{- define "ap.auditExportKeyName" -}}{{ include "ap.fullname" . }}-audit-export-key{{- end -}}

{{/*
The audit export's key as a file, for migrate and the reconciler. Optional:
without it the export alone waits, and says so.
*/}}
{{- define "ap.auditExportKeyVolume" -}}
- name: audit-export-key
  secret:
    secretName: {{ include "ap.auditExportKeyName" . }}
    defaultMode: 0440
    optional: true
{{- end -}}

{{- define "ap.auditExportKeyMount" -}}
- name: audit-export-key
  mountPath: /run/werft/audit-export
  readOnly: true
{{- end -}}

{{/*
The worker images' runtime combinations: images.workers as WORKER_IMAGES, or
the runtimes of images.worker and images.workerPrevious. The api and slack
judge release spec pins against them and the scheduler picks each session's
image by them, so all three render this one definition and cannot disagree.
*/}}
{{- define "ap.workerRuntimeEnv" -}}
{{- if .Values.images.workers }}
- name: WORKER_IMAGES
  value: {{ include "ap.workerImages" . | quote }}
{{- else -}}
{{- $current := .Values.images.worker.runtime -}}
{{- $previous := .Values.images.workerPrevious -}}
{{- include "ap.noCodexSingleImages" . -}}
{{- if and $previous.digest (not $previous.runtime) -}}
{{- fail "images.workerPrevious.runtime is required with images.workerPrevious.digest: set the runtime images.yml recorded for it" -}}
{{- end -}}
{{- if and $previous.runtime (not $previous.digest) -}}
{{- fail "images.workerPrevious.digest is required with images.workerPrevious.runtime" -}}
{{- end -}}
{{- if and $previous.digest (not $current) -}}
{{- fail "images.workerPrevious needs images.worker.runtime beside it" -}}
{{- end -}}
{{- range $name, $runtime := dict "images.worker.runtime" $current "images.workerPrevious.runtime" $previous.runtime -}}
{{- if $runtime -}}
{{- $_ := include "ap.checkRuntime" (dict "name" $name "runtime" $runtime) -}}
{{- end -}}
{{- end -}}
{{- with $current }}
- name: WORKER_IMAGE_RUNTIME
  value: {{ toJson . | quote }}
{{- end }}
{{- with $previous.runtime }}
- name: WORKER_IMAGE_PREVIOUS_RUNTIME
  value: {{ toJson . | quote }}
{{- end }}
{{- end }}
{{- end -}}

{{/*
Fails on every Codex runtime of images.worker and images.workerPrevious at
once, each with its own fix: the checks after it stop at the first.
*/}}
{{- define "ap.noCodexSingleImages" -}}
{{- $current := .Values.images.worker.runtime -}}
{{- $previous := .Values.images.workerPrevious -}}
{{- $codex := list -}}
{{- if and (kindIs "map" $current) (eq (toString $current.engine) "codex") -}}
{{- $codex = append $codex "images.worker.runtime.engine is codex, which no control host installs any more: set images.worker to the target release's Claude image from its files/release-images.json, repository, digest and runtime together; where an earlier values file set images.worker.runtime, pass images.worker.runtime: null in a file between it and the new image, so its keys do not merge in" -}}
{{- end -}}
{{- if and (kindIs "map" $previous.runtime) (eq (toString $previous.runtime.engine) "codex") -}}
{{- $codex = append $codex "images.workerPrevious.runtime.engine is codex, which no control host installs any more: set images.workerPrevious to a Claude image, repository, digest and runtime together, or empty it (digest: \"\", runtime: null); where an earlier values file set images.workerPrevious.runtime, pass images.workerPrevious.runtime: null in a file between it and the new image, so its keys do not merge in" -}}
{{- end -}}
{{- if $codex -}}
{{- fail (join ". " $codex) -}}
{{- end -}}
{{- end -}}

{{/*
images.workers as the WORKER_IMAGES JSON, newest first. Order, release times
and how many images of one engine are checked where the list is read: every
reader fails to start, and the upgrade check before it, on a list the
scheduler would refuse.
*/}}
{{- define "ap.workerImages" -}}
{{- $workers := .Values.images.workers -}}
{{- if not (kindIs "slice" $workers) -}}
{{- fail "images.workers must be a list of {repository, digest, runtime, releasedAt, retracted?}" -}}
{{- end -}}
{{- include "ap.noCodexWorkers" $workers -}}
{{- with .Values.images -}}
{{- if or .worker.digest .worker.runtime .workerPrevious.digest .workerPrevious.runtime -}}
{{- fail "images.workers replaces images.worker and images.workerPrevious: leave their digest and runtime empty, or set images.workers: [] to deploy images.worker alone (a packaged chart lists its images in images.workers)" -}}
{{- end -}}
{{- end -}}
{{- /* By engine: each engine's images are ordered and counted on their own. */ -}}
{{- $unretracted := dict -}}
{{- $entries := list -}}
{{- $digests := list -}}
{{- $newer := dict -}}
{{- range $index, $entry := $workers -}}
{{- $name := printf "images.workers[%d]" $index -}}
{{- if not (kindIs "map" $entry) -}}
{{- fail (printf "%s must be a map of repository, digest, runtime, releasedAt and retracted" $name) -}}
{{- end -}}
{{- with without (keys $entry) "repository" "digest" "runtime" "releasedAt" "retracted" -}}
{{- fail (printf "%s has unknown field(s): %s" $name (join ", " (sortAlpha .))) -}}
{{- end -}}
{{- if and (hasKey $entry "retracted") (not (kindIs "bool" $entry.retracted)) -}}
{{- fail (printf "%s.retracted must be true or false" $name) -}}
{{- end -}}
{{- $retracted := eq $entry.retracted true -}}
{{- if not (and (kindIs "map" $entry.runtime) $entry.runtime) -}}
{{- fail (printf "%s.runtime is required: set the runtime images.yml recorded for it" $name) -}}
{{- end -}}
{{- $_ := include "ap.checkRuntime" (dict "name" (printf "%s.runtime" $name) "runtime" $entry.runtime) -}}
{{- $engine := $entry.runtime.engine -}}
{{- if not $retracted -}}
{{- $_ := set $unretracted $engine (add1 (get $unretracted $engine | default 0)) -}}
{{- end -}}
{{- if not (and (kindIs "string" $entry.releasedAt) $entry.releasedAt) -}}
{{- fail (printf "%s.releasedAt must be the image's release time as a string, e.g. \"2026-11-10T00:00:00Z\"" $name) -}}
{{- end -}}
{{- /* RFC 3339 with seconds, a subset of what the readers accept: they compare in milliseconds (Date.parse) and read years below 100 as 19xx. */ -}}
{{- $at := toDate "2006-01-02T15:04:05Z07:00" $entry.releasedAt -}}
{{- if or (not (regexMatch `^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$` $entry.releasedAt)) $at.IsZero -}}
{{- fail (printf "%s.releasedAt %q is not an RFC 3339 time, e.g. \"2026-11-10T00:00:00Z\"" $name $entry.releasedAt) -}}
{{- end -}}
{{- if and (hasKey $newer $engine) (not ($at.Before (get $newer $engine))) -}}
{{- fail (printf "%s.releasedAt %s is not before the %s image above it: list each engine's newest image first" $name $entry.releasedAt $engine) -}}
{{- end -}}
{{- $_ := set $newer $engine $at -}}
{{- $image := include "ap.imageRef" (dict "root" $ "label" $name "image" $entry) -}}
{{- /* The distribution reference grammar the readers hold every image to. */ -}}
{{- if not (regexMatch `^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*(?::\d+)?/)?[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*@sha256:[0-9a-f]{64}$` $image) -}}
{{- fail (printf "%s.repository: %q is not an image reference the scheduler accepts" $name $image) -}}
{{- end -}}
{{- if has $entry.digest $digests -}}
{{- fail (printf "%s.digest %s is listed twice" $name $entry.digest) -}}
{{- end -}}
{{- $digests = append $digests $entry.digest -}}
{{- $rendered := dict "image" $image "runtime" $entry.runtime "released_at" $entry.releasedAt -}}
{{- if $retracted -}}
{{- $_ := set $rendered "retracted" true -}}
{{- end -}}
{{- $entries = append $entries $rendered -}}
{{- end -}}
{{- /* WORKER_IMAGES_PER_ENGINE, as workerImageListFromEnv: a retracted image stays listed beside its fix. */ -}}
{{- range $engine, $count := $unretracted -}}
{{- if gt $count 2 -}}
{{- fail (printf "images.workers lists %d unretracted %s images: at most 2 per engine, the newest and the release before it" $count $engine) -}}
{{- end -}}
{{- end -}}
{{- toJson $entries -}}
{{- end -}}

{{/*
Fails on every Codex entry of images.workers at once, retracted or not: one
fix for all of them, where the entry checks would stop at the first.
*/}}
{{- define "ap.noCodexWorkers" -}}
{{- $codex := list -}}
{{- range $index, $entry := . -}}
{{- if and (kindIs "map" $entry) (kindIs "map" $entry.runtime) (eq (toString $entry.runtime.engine) "codex") -}}
{{- $codex = append $codex (printf "images.workers[%d]" $index) -}}
{{- end -}}
{{- end -}}
{{- if $codex -}}
{{- fail (printf "images.workers lists Codex images, which no control host installs any more (%s): delete every Codex entry, retracted or not; if no unretracted Claude image is left, add the target release's Claude image from its files/release-images.json" (join ", " $codex)) -}}
{{- end -}}
{{- end -}}

{{/* The same rules as parseImageRuntime, which every reader starts with. */}}
{{- define "ap.checkRuntime" -}}
{{- $name := .name -}}
{{- $runtime := .runtime -}}
{{- with without (keys $runtime) "engine" "sdkVersion" "cliVersion" "profileDigestScheme" "profiles" "restorableSchemes" "restorableRuntimes" -}}
{{- fail (printf "%s has unknown field(s): %s" $name (join ", " (sortAlpha .))) -}}
{{- end -}}
{{- range $key := list "engine" "sdkVersion" "cliVersion" -}}
{{- $value := index $runtime $key -}}
{{- if not (and (kindIs "string" $value) $value) -}}
{{- fail (printf "%s.%s must be a non-empty string: set the runtime images.yml recorded" $name $key) -}}
{{- end -}}
{{- end -}}
{{- if eq (toString (index $runtime "engine")) "codex" -}}
{{- fail (printf "%s.engine is codex, which no control host installs any more" $name) -}}
{{- end -}}
{{- /* The engines with a checkpoint codec (the codecs package registers each). */ -}}
{{- $engines := list "claude" -}}
{{- if not (has (index $runtime "engine") $engines) -}}
{{- fail (printf "%s.engine must be one of: %s" $name (join ", " $engines)) -}}
{{- end -}}
{{- if hasKey $runtime "profileDigestScheme" -}}
{{- $scheme := index $runtime "profileDigestScheme" -}}
{{- if not (and (or (kindIs "float64" $scheme) (kindIs "int64" $scheme) (kindIs "int" $scheme)) (eq (float64 $scheme) (floor $scheme)) (ge (float64 $scheme) 1.0)) -}}
{{- fail (printf "%s.profileDigestScheme must be a positive integer" $name) -}}
{{- end -}}
{{- end -}}
{{- if hasKey $runtime "restorableSchemes" -}}
{{- $own := 1.0 -}}
{{- if hasKey $runtime "profileDigestScheme" -}}{{- $own = float64 (index $runtime "profileDigestScheme") -}}{{- end -}}
{{- $schemes := index $runtime "restorableSchemes" -}}
{{- $valid := kindIs "slice" $schemes -}}
{{- $hasOwn := false -}}
{{- if $valid -}}
{{- range $scheme := $schemes -}}
{{- if not (and (or (kindIs "float64" $scheme) (kindIs "int64" $scheme) (kindIs "int" $scheme)) (eq (float64 $scheme) (floor $scheme)) (ge (float64 $scheme) 1.0)) -}}
{{- $valid = false -}}
{{- else if eq (float64 $scheme) $own -}}
{{- $hasOwn = true -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if not (and $valid $hasOwn) -}}
{{- fail (printf "%s.restorableSchemes must be positive integers that include profileDigestScheme" $name) -}}
{{- end -}}
{{- end -}}
{{- if hasKey $runtime "restorableRuntimes" -}}
{{- $builds := index $runtime "restorableRuntimes" -}}
{{- $valid := kindIs "slice" $builds -}}
{{- if $valid -}}
{{- range $build := $builds -}}
{{- if not (kindIs "map" $build) -}}
{{- $valid = false -}}
{{- else -}}
{{- $sdk := index $build "sdkVersion" -}}
{{- $cli := index $build "cliVersion" -}}
{{- if or (without (keys $build) "sdkVersion" "cliVersion") (not (and (kindIs "string" $sdk) $sdk (kindIs "string" $cli) $cli)) (and (eq $sdk (index $runtime "sdkVersion")) (eq $cli (index $runtime "cliVersion"))) -}}
{{- $valid = false -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if not $valid -}}
{{- fail (printf "%s.restorableRuntimes must be {sdkVersion, cliVersion} builds other than its own" $name) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
The images the scheduler launches, and the upgrade check judges: the list
rides in ap.workerRuntimeEnv, so only single-image settings render here.
*/}}
{{- define "ap.workerImageEnv" -}}
{{- if not .Values.images.workers }}
- name: WORKER_IMAGE
  value: {{ include "ap.image" (dict "root" . "name" "worker") | quote }}
{{- if .Values.images.workerPrevious.digest }}
- name: WORKER_IMAGE_PREVIOUS
  value: {{ include "ap.image" (dict "root" . "name" "workerPrevious") | quote }}
{{- end }}
{{- end }}
{{- end -}}

{{/*
The image the conversation runtime runs: the newest Claude worker image that
is not retracted, and nothing when there is none.
*/}}
{{- define "ap.conversationRuntimeImage" -}}
{{- if .Values.images.workers -}}
{{- include "ap.noCodexWorkers" .Values.images.workers -}}
{{- $image := "" -}}
{{- range $index, $entry := .Values.images.workers -}}
{{- if and (not $image) (kindIs "map" $entry) (kindIs "map" $entry.runtime) (eq $entry.runtime.engine "claude") (not (eq $entry.retracted true)) -}}
{{- $image = include "ap.imageRef" (dict "root" $ "label" (printf "images.workers[%d]" $index) "image" $entry) -}}
{{- end -}}
{{- end -}}
{{- $image -}}
{{- else -}}
{{- include "ap.noCodexSingleImages" . -}}
{{- $runtime := .Values.images.worker.runtime -}}
{{- if or (not $runtime) (eq (toString $runtime.engine) "claude") -}}
{{- include "ap.image" (dict "root" . "name" "worker") -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
"true" when the release runs the conversation runtime: it is enabled and there
is a Claude worker image for it. Everything the chart adds for the runtime
follows this, so a release without that image renders none of it.
*/}}
{{- define "ap.conversationRuntimeOn" -}}
{{- if and .Values.conversationRuntime.enabled (include "ap.conversationRuntimeImage" .) -}}true{{- end -}}
{{- end -}}

{{- define "ap.apiHost" -}}{{ include "ap.fullname" . }}-api{{- end -}}
{{- /* The api's /internal listener, on a ClusterIP Service of its own. */}}
{{- define "ap.apiInternalHost" -}}{{ include "ap.apiHost" . }}-internal{{- end -}}
{{- define "ap.workerGatewayUrl" -}}http://{{ include "ap.apiInternalHost" . }}:3200{{- end -}}
{{- /* The address the scheduler ends up with: its env lists the chart's value, then config.limits, then scheduler.extraEnv, and the last one wins. An empty value set there stays empty. */}}
{{- define "ap.schedulerGatewayUrl" -}}
{{- $url := include "ap.workerGatewayUrl" . -}}
{{- range $values := list .Values.config.limits .Values.scheduler.extraEnv -}}
{{- if hasKey $values "WORKER_GATEWAY_URL" -}}
{{- $url = index $values "WORKER_GATEWAY_URL" | toString -}}
{{- end -}}
{{- end -}}
{{- $url -}}
{{- end -}}
{{- define "ap.proxyHost" -}}{{ include "ap.fullname" . }}-egress-proxy{{- end -}}
{{- /* Headless, every proxy Pod. Not "<proxyHost>-pods": with a 50-character fullname that passes a Service name's 63. */}}
{{- define "ap.proxyPodsHost" -}}{{ include "ap.fullname" . }}-proxy-pods{{- end -}}
{{- /* Where workers reach the proxy: the scheduler hands it on, the API refuses a push adding it. One definition keeps the two the same. */}}
{{- define "ap.executionEgressEnv" -}}
- name: EXECUTION_EGRESS_PROXY_URL
  value: {{ printf "http://%s:3128" (include "ap.proxyHost" .) | quote }}
- name: EXECUTION_EGRESS_CREDENTIAL_PORT
  value: "3129"
{{- end -}}

{{/*
The TCP ports the egress proxy's own egress admits, as NetworkPolicy port
ranges: every port but the database's, the two metrics listeners' and
networkPolicy.egressProxy.denyPorts. A policy only allows, so what is denied
is what no range holds.
*/}}
{{- /* What the API holds a private upstream off beside what it finds by itself: its own Services by name, the last of them every api Pod's address, then the operator's. */}}
{{- define "ap.privateDenyHosts" -}}
{{- $api := include "ap.apiHost" . -}}
{{- $own := list $api (printf "%s-authorizer" $api) (include "ap.apiInternalHost" .) (printf "%s-pods" $api) -}}
{{- if .Values.api.metrics.enabled }}{{- $own = append $own (printf "%s-metrics" $api) }}{{- end -}}
{{- join "," (compact (append $own (.Values.config.egress.privateDenyHosts | default ""))) -}}
{{- end -}}
{{- /* Every Service this chart renders, by name: the API holds an upstream registered as private off each and what it resolves to, whatever config.egress.privateDenyHosts says. The scheduler, reconciler, Slack and conversation runtime have no Service and serve nothing (networkPolicies.yaml holds their Pods' ingress). render-check.ts compares the list with the rendered Services. */}}
{{- /* Fails when a value names INSTALLATION_COMPONENT_HOSTS, INSTALLATION_REPORTING_HOSTS or INSTALLATION_PROXY_ADDRESSES_URL: the chart's own lists are the floor, and no value may shorten them or point the API's question elsewhere. */}}
{{- define "ap.componentHostsReserved" -}}
{{- $names := keys .Values.config.limits -}}
{{- range $key := list "api" "scheduler" "reconciler" "slack" "egressProxy" "metrics" -}}
{{- $names = concat $names (keys (index $.Values $key).extraEnv) -}}
{{- end -}}
{{- range $reserved := list "INSTALLATION_COMPONENT_HOSTS" "INSTALLATION_REPORTING_HOSTS" "INSTALLATION_PROXY_ADDRESSES_URL" "INSTALLATION_INSPECTED_SERVICES" -}}
{{- if has $reserved $names -}}
{{- fail (printf "%s must not be set through extraEnv or config.limits; the chart names its own Services, and config.egress.privateDenyHosts adds the operator's" $reserved) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- /* The component hosts that answer with Pods, each of which reports every address it holds: the two headless Services, each with the component its Pods report as. An address one answers with is covered only by a Pod of that component. */}}
{{- define "ap.reportingHosts" -}}
{{- printf "%s-pods=api,%s=egress-proxy" (include "ap.apiHost" .) (include "ap.proxyPodsHost" .) -}}
{{- end -}}
{{- /* Where the API asks every proxy Pod for the addresses it holds at that moment: the headless name, which answers with each Pod, and the credential listener's port. */}}
{{- define "ap.proxyAddressesUrl" -}}
{{- printf "http://%s:3129" (include "ap.proxyPodsHost" .) -}}
{{- end -}}
{{- define "ap.componentHosts" -}}
{{- $api := include "ap.apiHost" . -}}
{{- $proxy := include "ap.proxyHost" . -}}
{{- $hosts := list $api (printf "%s-authorizer" $api) (include "ap.apiInternalHost" .) (printf "%s-pods" $api) $proxy (include "ap.proxyPodsHost" .) -}}
{{- if .Values.api.metrics.enabled }}{{- $hosts = append $hosts (printf "%s-metrics" $api) }}{{- end -}}
{{- if .Values.metrics.enabled }}{{- $hosts = concat $hosts (list (printf "%s-metrics" (include "ap.fullname" .)) (printf "%s-metrics-pods" (include "ap.fullname" .))) }}{{- end -}}
{{- if include "ap.conversationRuntimeOn" . }}{{- $hosts = append $hosts (printf "%s-conversation-runtime" (include "ap.fullname" .)) }}{{- end -}}
{{- join "," $hosts -}}
{{- end -}}
{{- /* The peers of the proxy's egress: every address of both families but exceptCidrs. Nothing when none is named: a rule with no `to` is every peer. */}}
{{- define "ap.proxyEgressPeers" -}}
{{- with .Values.networkPolicy.egressProxy.exceptCidrs -}}
to:
  - ipBlock:
      cidr: 0.0.0.0/0
      {{- $v4 := list }}{{- range . }}{{- if not (contains ":" .) }}{{- $v4 = append $v4 . }}{{- end }}{{- end }}
      {{- with $v4 }}
      except:
        {{- toYaml . | nindent 8 }}
      {{- end }}
  - ipBlock:
      cidr: "::/0"
      {{- $v6 := list }}{{- range . }}{{- if contains ":" . }}{{- $v6 = append $v6 . }}{{- end }}{{- end }}
      {{- with $v6 }}
      except:
        {{- toYaml . | nindent 8 }}
      {{- end }}
{{- end -}}
{{- end -}}
{{- define "ap.proxyEgressPorts" -}}
{{- $denied := list (printf "%05d" (int .Values.networkPolicy.slack.databasePort)) (printf "%05d" (int .Values.api.metrics.port)) (printf "%05d" (int .Values.metrics.port)) -}}
{{- range .Values.networkPolicy.egressProxy.denyPorts }}{{- $denied = append $denied (printf "%05d" (int .)) -}}{{- end -}}
{{- if has "00053" $denied }}{{- fail "the egress proxy cannot be held off port 53 (networkPolicy.egressProxy.denyPorts, networkPolicy.slack.databasePort, api.metrics.port, metrics.port): 53 is DNS, which it resolves every upstream by" }}{{- end -}}
{{- $next := 1 -}}
{{- range ($denied | uniq | sortAlpha) }}
{{- $port := atoi (trimPrefix "0" (trimPrefix "0" (trimPrefix "0" (trimPrefix "0" .)))) -}}
{{- if gt $port $next }}
- {protocol: TCP, port: {{ $next }}, endPort: {{ sub $port 1 }}}
{{- end }}
{{- $next = int (add $port 1) -}}
{{- end }}
{{- if le $next 65535 }}
- {protocol: TCP, port: {{ $next }}, endPort: 65535}
{{- end }}
{{- end -}}

{{- define "ap.positiveInt" -}}
{{- if not (and (or (kindIs "float64" .value) (kindIs "int64" .value) (kindIs "int" .value)) (eq (float64 .value) (floor .value)) (ge (float64 .value) 1.0)) -}}
{{- fail (printf "%s must be a positive integer (got %v)" .name .value) -}}
{{- end -}}
{{- end -}}

{{- /* Startup and liveness of a role that waits for the API's recorded deletions,
which a restart does not end. --health is asked first: it is enough outside the
wait, and the release before, whose image this chart may run, has no --alive. */ -}}
{{- define "ap.aliveCommand" -}}
{{- $ask := printf "bun run apps/control-host/src/main.ts %s" . -}}
{{- list "sh" "-c" (printf "%s --health || exec %s --alive" $ask $ask) | toJson -}}
{{- end -}}

{{- /* A component's Pods over zones, then nodes; ScheduleAnyway never leaves one unscheduled. */ -}}
{{- define "ap.topologySpread" -}}
{{- range list "topology.kubernetes.io/zone" "kubernetes.io/hostname" }}
- maxSkew: 1
  topologyKey: {{ . }}
  whenUnsatisfiable: ScheduleAnyway
  labelSelector:
    matchLabels:
      {{- include "ap.selectorLabels" (dict "root" $.root "component" $.component) | nindent 6 }}
{{- end }}
{{- end -}}

{{- /* Off renders nothing. */ -}}
{{- define "ap.podDisruptionBudget" -}}
{{- if .values.enabled }}
{{- include "ap.positiveInt" (dict "name" (printf "%s.podDisruptionBudget.maxUnavailable" .label) "value" .values.maxUnavailable) }}
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: {{ .name }}
  labels:
    {{- include "ap.labels" (dict "root" .root "component" .component) | nindent 4 }}
spec:
  maxUnavailable: {{ int .values.maxUnavailable }}
  selector:
    matchLabels:
      {{- include "ap.selectorLabels" (dict "root" .root "component" .component) | nindent 6 }}
{{- end }}
{{- end -}}
