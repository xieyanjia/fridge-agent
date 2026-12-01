# 冰箱開飯

微型應用程式設計實務期末專題。用家庭的實際庫存、標示日期、份數與忌口來回答「今晚能煮什麼」。食材入庫或烹煮確認後，再試算會反映更新後的庫存。

## 和組員一起開發

專題儲存庫為 [xieyanjia/fridge-agent](https://github.com/xieyanjia/fridge-agent)。

儲存庫擁有者先將組員的 GitHub 帳號加入協作者。組員接受邀請後，可在 GitHub 儲存庫頁面選擇 **Code → Open with GitHub Desktop**，將專案下載到自己的電腦。

使用終端機下載時，先執行以下命令，再進入專案資料夾。

```powershell
git clone https://github.com/xieyanjia/fridge-agent.git
cd fridge-agent
```

第一次執行時，雙擊 **Start_Demo.cmd** 可開啟示範。需要完整 MAF 與 Chainlit 的組員，依下方步驟使用 Python 3.12 安裝環境，並從 `.env.example` 建立自己的 `.env`。

用 GitHub Desktop 更新時，先按 **Fetch origin / Pull origin** 取得組員的最新版本。修改完成後，填寫本次修改的簡短說明，按 **Commit**，再按 **Push origin** 上傳。多人同時改同一個功能時，可先用 **Current branch → New branch** 建立自己的分支，推送後按 **Create Pull Request**，讓組員檢查後合併。

使用終端機的組員，可在從 GitHub clone 的專案資料夾依序操作。

```powershell
git switch main
git pull --ff-only
git switch -c feature/my-change
# 編輯並儲存檔案後
git status
git add README.md
# 將 README.md 換成自己這次修改的檔案
git commit -m "Describe the change"
git push -u origin feature/my-change
```

推送後，到 GitHub 儲存庫建立 Pull Request。下一次改其他功能時，從更新過的 `main` 另建新分支。GitHub 分享程式、食譜與示範資料。每個人的模型設定保存在自己的 `.env`，個人冰箱庫存保存在自己的 SQLite 資料庫。需要多人共用同一份即時庫存時，可再部署共用後端。

## 一分鐘打開 Demo

在 Windows 解壓後雙擊 **Start_Demo.cmd**。也可在這個資料夾執行：

```powershell
python web_demo.py --demo --browser
```

打開 [http://127.0.0.1:8760](http://127.0.0.1:8760)。這個模式只需要 Python 3.10 以上，會建立獨立的示範庫存。關閉終端機可結束 Demo。日常試用可省略 `--demo`，以空白的家庭庫存開始，後續操作會保存在 `instance/kitchen.sqlite3`。

## 6 分鐘展示流程

| 時間 | 操作 | 老師看得到的結果 |
|---|---|---|
| 0:00–1:00 | 選兩人份、指定豆腐、最多補買一種，排除雞蛋 | 蔥香煎豆腐缺 **180 g**。庫存中已過標示日期的 200 g 批次仍可查到。 |
| 1:00–2:00 | 上傳 `data/demo_receipt.png`，或點「試用示範收據」。核對後按「確認入庫」 | 新增嫩豆腐 300 g 和番茄 200 g。可用豆腐由 120 g 變成 **420 g**，「番茄豆腐煮」變成庫存足夠。 |
| 2:00–3:00 | 輸入「改成三人份，不買」 | 保留豆腐和排除雞蛋。兩人份豆腐 300 g 換算為三人份 450 g，最接近的菜還缺 **30 g 豆腐**。 |
| 3:00–4:30 | 改回「兩人份」。查看番茄豆腐煮，確認煮完，再撤銷 | 依批次用掉 120 g 和 180 g。庫存由 420 g 變成 **120 g**，撤銷後回到 **420 g**。 |
| 4:30–5:15 | 選豆腐或雞胸肉，點「查食譜 API」 | 顯示 TheMealDB 查詢結果與來源。外部回應不可用時，畫面標示並列出內建食譜。 |
| 5:15–6:00 | 展開「這次怎麼算」，或切到 DevUI | 展示實際 Workflow 步驟與檔案型 MCP。 |

## 在 VS Code 啟用 MAF 與 Chainlit

在專案資料夾開啟 VS Code。建議使用 Python 3.12。選擇 `.venv\Scripts\python.exe` 作為 Python 解譯器。

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
.\.venv\Scripts\chainlit.exe run chainlit_app.py --host 127.0.0.1 --port 8000
```

開啟 [http://127.0.0.1:8000](http://127.0.0.1:8000)。可貼上「兩人份，不吃雞蛋，想用豆腐，最多補買一種」，接著輸入 `/示範收據`、`/庫存`、`/食譜 豆腐`。點選聊天訊息底下的操作，就能確認入庫、查看食譜、確認煮完與撤銷。若要修改辨識結果，可輸入 `/修正 1 嫩豆腐 300 g`，再點新預覽的確認鍵。

MAF 可單獨搭配本機 Web。若先練課堂後端，可安裝 `requirements-maf.txt`，再執行：

```powershell
.\.venv\Scripts\python.exe web_demo.py --demo --maf --browser
```

工作流每次建立新的試算。SQLite 保留家庭狀態。示範模式讀取內附樣本收據的對應明細，真正的多模態辨識請切換 Azure 或 Ollama。

### 啟用對話與自訂收據辨識

在環境設定選擇 `PANTRY_LLM=azure` 並填入 Azure OpenAI 端點、部署名稱、金鑰與影像部署。如使用一個支援影像的部署，可共用部署名稱。

也可選擇 `PANTRY_LLM=ollama`，在當前電腦啟動 Ollama 與選定模型。範例設定用 Llama 作文字對話、Gemma 作圖片輸入，可替換為已安裝且支援相應功能的模型。

- `/聊 這個冰箱目前有什麼？` 走 MAF 正式模型串流，多輪 Agent Session 會延續對話。
- `/網搜 豆腐` 在 Azure 模式嘗試 Responses 的搜尋工具。請使用已啟用該工具的部署。Demo 與 Ollama 模式走公開食譜搜尋。
- 照片上的包裝數量、實際重量和標示日期都可以在入庫前複核。圖上沒有日期時可依包裝補填。

### 啟用 HTTP MCP 和 DevUI

另開一個終端機，執行 `.\.venv\Scripts\python.exe mcp_recipes.py`。在環境設定填入 `PANTRY_RECIPE_MCP_URL=http://127.0.0.1:8765/mcp`，再重新啟動介面。原型以本機 loopback 驗證 Streamable HTTP。部署時可改成組內維護的受控 MCP URL。

另開終端機執行 `.\.venv\Scripts\python.exe devui_demo.py`，到 [http://127.0.0.1:8080](http://127.0.0.1:8080) 選「晚餐規劃」。可試用「兩人份，不吃蛋，想用豆腐」或貼入 JSON `{"servings":2,"max_buy":1,"excludes":["雞蛋"],"focus":"豆腐"}`。開啟 Tracing 可看 Workflow 各步驟。這是教室本機開發用途。

## 課堂技術與程式位置

| 技術 | 對應 |
|---|---|
| VS Code、Python | Python 環境與可重現的套件版本 |
| Azure OpenAI、Ollama | `maf_app.py` 的兩種模型來源 |
| 文字生成、串流、影像 | `maf_app.py` 的 Agent 與 `chainlit_app.py` 的訊息事件 |
| 多輪、函數呼叫 | `talk.py` 的條件延續，MAF Agent Session 和庫存查詢工具 |
| 網搜、食譜 API | `maf_app.py` 的 Responses 網搜，`recipe_api.py` 的 TheMealDB |
| 自建 MCP、遠端 MCP、檔案型 MCP | `mcp_files.py` 的 stdio 與 `mcp_recipes.py` 的 Streamable HTTP |
| 多重 Agent、Workflow | 收據辨識與晚餐規劃 Agent，三步驟規劃流程 |
| Agent Skill | `app_skills/dinner-planning/SKILL.md` 與規則資源 |
| Chainlit、DevUI | `chainlit_app.py` 與 `devui_demo.py` |
| 檔案、狀態持久化 | CSV 匯入與採買清單、`kitchen.py` 的 SQLite 庫存交易 |

## 測試與來源

```powershell
python -m unittest discover -s tests -v
```

案例包含日期批次、克與公斤換算、重複入庫、併發扣料、撤銷、多輪改份數，以及 API 回應和斷線。CSV 用 UTF-8 編碼。必要欄位為食材、數量、單位，日期和位置可以留空。請先用示範資料練習上台流程。

- [Python Dev in VS Code](https://mobiledev.tw/python-dev-in-vs-code/)
- [Intro to MAF](https://mobiledev.tw/intro-to-mafmicrosoft-agent-framework/)
- [MS Ignite 2026 Experience Share](https://mobiledev.tw/ms-ignite-2026-experience-share/)
- [MAF Agent Skill](https://mobiledev.tw/agent-skill-in-mafmicrosoft-agent-framework/)
- [DevUI for MAF](https://mobiledev.tw/devui-for-maf/)
- [MAF with Chainlit](https://mobiledev.tw/maf-with-chainlit/)
- [MAF with Workflow](https://mobiledev.tw/maf-with-workflow/)
- [TheMealDB API](https://www.themealdb.com/api.php)
- [Agent Skills](https://learn.microsoft.com/en-us/agent-framework/agents/skills?pivots=programming-language-python)
- [Chainlit 文件](https://docs.chainlit.io/)
