# 珠宝送检与签证发运台

本机服务记录商家送检、独立机构领样和出报告、柜台签发证书及承运签收。每份报告和证书都关联一件实物。系统使用本地合成资料，检验结论来自操作员录入，影像以编号、SHA-256 和角度留档。

## 启动

需要 Node.js 22.16 及以上。安装锁定依赖后，可以编译、测试和运行标准演示。

```sh
npm run build
npm test
npm run demo
npm start
```

默认端口为 3000，仅监听 `127.0.0.1`。环境变量 `PORT` 和 `INSPECTION_DB` 指定端口和 SQLite 文件。本地可信客户端声明 `X-Inspection-User` 与 `X-Inspection-Role`。岗位为 `merchant`、`desk`、`lab` 或 `carrier`。写入使用 JSON 与 `Idempotency-Key`，同一岗位、员工和请求编号重放完全相同的操作可取回原回执。校验失败不消耗业务版本。带 `expected` 的操作须使用当前物件版本，避免陈旧交割覆盖新的事实。

业务时间为 Unix 分钟整数。重量为毫克。监测时段为开始包含、终点不包含。同一封条只登记到一个物件。影像条目使用 {id, digest, caption}，要求多视角的操作不能重复使用同一摘要。实验室只看到自己经手的项目和证据，柜台可查看完整链路。

## 办理顺序

1. 柜台通过 `POST /merchants`、`/policies` 和 `/labs` 登记经营范围、必检项、重量容差、报告时限和机构能力。商家使用 `POST /orders` 登记目的地和若干实物。
2. `POST /items/:id/receive` 核对标签、外观、影像和封条。 `GET /items/:id/labs` 显示可分派机构和原因。 `POST /items/:id/assign` 以容量和独立性挑选机构。 `POST /assignments/:id/sample` 核对实物交到该机构。尚未交样时可用 `cancel` 撤销分派。
3. 机构在 `POST /assignments/:id/report` 提交测重、材质、封条及每项证据，`return` 归还实物。检查项包括 `identity`、`material`、`weight`、`appearance`，结果为 `pass`、`fail`、`uncertain`。机构不能为别人的任务签字。
4. 物件归还后，`POST /items/:id/certificate` 从该件的最新合格报告出证。 `POST /waybills` 按 `carrier`、多条 `items` 的实物编号、预期版本、封条和影像出库。承运岗按 `POST /waybills/:id/accept` 核对全部封条，再用 `deliver` 登记签收。在确认接货前可凭完整实物在 `reject` 退交。
5. 若报告或实物待核对，可通过 `POST /items/:id/holds` 暂停待办，以 `POST /holds/:id/resolve` 保存处理理由。机构发现异常可提交 `POST /assignments/:id/incident`，经原机构退样后由柜台在 `/incidents/:id/close` 决定重派或退回。柜台发出 `return-notice` 后由原商家核对封条并签收。
6. 买家实际签收后申请退回时，柜台以原签收回执登记：`POST /buyer-returns` 引用 `receipt` 和其中的实物，`POST /buyer-returns/:id/receive` 扫码入库并给出 `same`、`new`、`unknown` 或 `acknowledge` 结论。`same` 须原封、标签、外观、重量容差及至少一张原留存影像都能对应；`new` 表示封条/外观/重量已改动，须重新检查；`unknown` 转入隔离，`acknowledge` 只登记收到待核对象，不据此认作原物。`identify` 可对隔离对象复核，`quarantine` 与 `decline` 分别保持隔离或拒收。`POST /buyer-returns/:id/relist` 由原商家创建面向新收货人的转售订单和实物，须使用新封条和新用途影像；同一签收件同时只能有一件被认作原物并上架，存在未决候选时不得同时标为可售。
7. 柜台盘点先读取 `GET /desk/inventory`，再以当时封条和版本提交扫描。缺件可自动形成冻结单。通知由 `POST /items/:id/briefings` 针对真实业务事实签发，商家可在 `GET /briefings` 查阅并签收。

## 查询

- `GET /orders/:id` 查订单进度，`GET /items/:id` 查实物及交接，`/items/:id/evidence` 查影像出现在哪些步骤。
- `GET /buyer-returns` 及 `/buyer-returns/:id` 查原签收、当前实物归属、退回核对结论和重新上架来由；`/desk/operations` 按订单列出待办时也会提示待接收、待核对、待隔离处理或待上架的买家退回。转售实物在同一次转售交割后须使用新的合格报告出证，原订单证书和原买家资料不会用于新交割。
- `GET /desk/queue` 区分待送样、待归还、待签发和不能放行。 `/desk/operations` 按订单列出需要处理的异常。
- `GET /labs/:id/work` 查机构任务，`/labs/:id/load?from=...&to=...` 核对历史在手任务，`/desk/report-coverage` 看必检覆盖。
- `GET /waybills/:id/proof` 核对出库影像链、证书和送达。 `GET /desk/reconcile` 检查实物、报告与所有运单的登记关系。
- `GET /desk/history` 按业务编号和值变更序查操作，`/desk/check-ledger` 复算事务及其前后关联。SQLite 写入原子保存已受理的事实、幂等回执和历史。示例和测试使用独立临时文件。

代码按实物入场与证据、检验机构与报告、签证和发运、HTTP 接入和本地事务组织。演示验证从登记到实际签收的完整业务操作。
