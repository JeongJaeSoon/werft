## 5. 기억 파일

### 전이 표

| 지금 상태 | `harvest_clean` | `harvest_quarantined` | `harvest_delete` | `release` | `revert` | `purge` | `source_deleted` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `absent` | `active`, written | `quarantined`, kept | 거절 | 거절 | 거절 | 거절 | 거절 |
| `active` | `active`, written | `active`, kept | `deleted`, kept | `active`, released | `active`, written | `absent` | `absent` |
| `quarantined` | `active`, written | `quarantined`, kept | 거절 | `active`, released | 거절 | `absent` | `absent` |
| `deleted` | `active`, written | `deleted`, kept | 거절 | `active`, released | `active`, written | `absent` | `absent` |

### 막을 전이
