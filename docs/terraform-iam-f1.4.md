# F1.4: IAM y Terraform sin llaves de larga duración

Marcadores: 🟢 hecho y verificado, 🟡 hecho sin validar contra AWS o requiere paso manual, ⚪ pendiente.

## Qué cambió

| Elemento | Antes | Ahora | Estado |
|---|---|---|---|
| Usuario IAM de Vercel | `aws_iam_user` + `aws_iam_access_key` con la llave secreta en el state y en outputs | Sin usuario ni llave. Rol `ollinai-vercel-app` asumido por OIDC (`aws_iam_openid_connect_provider.vercel`) | 🟢 `tofu validate` OK; 🟡 no aplicado en AWS |
| Outputs de credenciales | `vercel_iam_access_key_id`, `vercel_iam_secret_access_key` | Eliminados. Solo `vercel_role_arn` (no es secreto) | 🟢 |
| Rol compartido de Lambdas | Un rol `lambda_execution` para 6 Lambdas con `Scan` y `index/*` | Un rol y una política por Lambda (`aws_iam_role.lambda["<nombre>"]`) | 🟢 validate; 🟡 no aplicado |
| `dynamodb:Scan` | En todas las Lambdas y en Vercel | Solo `retention_archiver`, limitado a config, events e incidents | 🟡 excepción documentada |
| Streams de DynamoDB | `stream/*` y `ListStreams` | Solo `events.stream_arn` con DescribeStream, GetRecords, GetShardIterator (solo `risk_scorer`) | 🟡 |
| Rol de residency | `arn:aws:iam::*:role/...` y ExternalId literal | Cuentas en `residency_allowed_account_ids` (por defecto `[]`, sin permiso) y `residency_external_id` | 🟡 |
| Guardia | No existía | `scripts/check-tf-no-secrets.sh` | 🟢 pasa; falla con el fixture anterior |
| Cliente AWS en la app | Usa credenciales por variables de entorno | Usa `awsCredentialsProvider` (`@vercel/functions/oidc`) solo si `AWS_ROLE_ARN` está definido y no hay endpoint local; si no, cadena por defecto | 🟡 tests pasan; no probado con Vercel real |

## Decisiones

- **OIDC en lugar de usuario IAM.** El ADR 0003 pide no tener llaves de larga duración. Con un usuario IAM la llave secreta queda en el state (aunque el output sea `sensitive`). Vercel emite un token OIDC por invocación y AWS lo cambia por credenciales temporales.
- **Confianza exacta.** El rol solo acepta `aud = https://vercel.com/<team>` y `sub = owner:<team>:project:<proyecto>:environment:<entorno>` con `StringEquals`. `vercel_team_slug` y `vercel_project_name` no tienen valor por defecto; `vercel_environments` por defecto es `["production"]` y se valida contra production, preview y development.
- **Un rol por Lambda.** Los verbos, tablas e índices salen de los `Command` usados en `src/lambdas/<nombre>/handler.ts`. Cada índice se lista por ARN, sin `index/*`.
- **Vercel sin Scan.** La política deriva de `src/app` y `src/lib`: sin `Scan`, `BatchGetItem` ni `ConditionCheckItem` (`TransactWriteCommand` solo usa `Put`, que se autoriza con `PutItem`). SQS solo `SendMessage` y `GetQueueUrl` (el cliente resuelve la URL por nombre). La tabla `ollinai-ml` no se concede.
- **Revisión de verbos de Vercel.** Se quitó `GetItem` sobre events (sin llamadas). `Query` sobre audit se mantiene: lo usa `src/app/api/audit/route.ts`.
- **Excepción de Scan.** `retention_archiver` hace 3 `ScanCommand` (`handler.ts:135,239,291`). Seguimiento recomendado: reemplazarlos por `Query` sobre un GSI de expiración y quitar `Scan`. Se mantiene como excepción: reemplazarlo exige nuevos GSI y cambios en el handler, fuera de este cambio, y requiere aprobación explícita. El script de guardia solo permite `dynamodb:Scan` dentro del recurso `retention_archiver`.
- **Logs.** Se usa `AWSLambdaBasicExecutionRole` (política administrada de AWS, que usa `Resource "*"` para logs). Es el único comodín de recurso y no está en el código del repositorio.

## Pasos manuales de migración

1. Definir en `terraform.tfvars` `vercel_team_slug` y `vercel_project_name` (ver `terraform.tfvars.example`).
2. Ejecutar `plan` y revisar. Debe crear el proveedor OIDC y el rol, y destruir el usuario IAM y su llave. 🟡 No se ejecutó `plan` contra AWS real.
3. Aplicar en dos pasos para evitar corte: primero crear el rol (`-target=aws_iam_role.vercel_app` y sus políticas), configurar Vercel, y después aplicar completo.
4. En Vercel definir `AWS_ROLE_ARN` (output `vercel_role_arn`) y `AWS_REGION`.
5. El código ya usa `awsCredentialsProvider` cuando `AWS_ROLE_ARN` existe (`src/lib/dynamo/client.ts`, `src/lib/sqs/client.ts`). Desplegar la app con este cambio antes de destruir la llave. 🟡
6. Quitar `AWS_ACCESS_KEY_ID` y `AWS_SECRET_ACCESS_KEY` de Vercel. Revisar `scripts/sync-vercel-env.sh` por si las vuelve a escribir.
7. Aplicar para destruir la llave. Desactivar y borrar la llave antiguas si siguen en IAM.
8. Higiene del state: la llave secreta anterior sigue en versiones previas del state en el bucket S3. Borrar las versiones antiguas del objeto `production/terraform.tfstate`, confirmar cifrado del bucket (el bootstrap ya lo activa) y limitar el acceso de lectura.
9. Revisar CloudTrail por uso de la llave antigua (`userIdentity.accessKeyId`) para detectar accesos no esperados.

## Hallazgos fuera de alcance (sin cambios)

- `ecr.tf`: el repositorio de rules tiene `scan_on_push = false`.
- `ecr.tf`: `ecr_image_tag_mutability` es una variable; mantener `IMMUTABLE`.
- Las colas SQS dependen del cifrado administrado por defecto del proveedor; no hay KMS propio.
- `eventbridge.tf`, `sqs.tf` y `ecr.tf` no tienen políticas con `Principal "*"`.
- No hay `aws_lambda_function` para `residency_processor` en `lambda.tf`; el rol existe pero nada lo usa aún.
- Los outputs de URLs de colas y ARNs no son secretos.

## Verificación

- 🟢 Workflow `.github/workflows/terraform-guard.yml` ejecuta el script en CI.
- 🟢 `bash scripts/check-tf-no-secrets.sh` termina en 0, y falla (código 1) con una copia del `vercel_iam.tf` anterior.
- 🟢 `tofu fmt -check -recursive infra/terraform` (OpenTofu 1.8.5).
- 🟢 `tofu init -backend=false` y `tofu validate` en `infra/terraform` y `infra/terraform/bootstrap`.
- 🟡 `terraform` (HashiCorp) no se probó; la sintaxis usada es común a ambos.
- ⚪ `plan`/`apply` contra AWS real no ejecutados.
