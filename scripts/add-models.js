// 批量添加模型到配置数据库的脚本
const fs = require('fs');
const path = require('path');

// 需要添加的模型列表
const newModels = [
  { id: 'qwen3-coder-480b-a35b', name: 'Qwen3 Coder 480B', supportsImage: false, supportsQuickReply: false },
  { id: 'qwen3-vl-32b', name: 'Qwen3 VL 32B', supportsImage: true, supportsQuickReply: true },
  { id: 'qwen3-vl-235b-a22b', name: 'Qwen3 VL 235B', supportsImage: true, supportsQuickReply: false },
  { id: 'qwen3.5-397b-a17b', name: 'Qwen3.5 397B', supportsImage: false, supportsQuickReply: false },
  { id: 'glm-5', name: 'GLM 5', supportsImage: false, supportsQuickReply: true },
  { id: 'glm-5.1', name: 'GLM 5.1', supportsImage: false, supportsQuickReply: true },
  { id: 'glm-4.7', name: 'GLM 4.7', supportsImage: false, supportsQuickReply: true },
  { id: 'glm-4.6', name: 'GLM 4.6', supportsImage: false, supportsQuickReply: true },
  { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', supportsImage: false, supportsQuickReply: true },
  { id: 'deepseek-v3.2', name: 'DeepSeek V3.2', supportsImage: false, supportsQuickReply: true },
  { id: 'minimax-m2', name: 'MiniMax M2', supportsImage: false, supportsQuickReply: true },
  { id: 'minimax-m2.5', name: 'MiniMax M2.5', supportsImage: false, supportsQuickReply: true },
  { id: 'minimax-m2.7', name: 'MiniMax M2.7', supportsImage: false, supportsQuickReply: true },
];

// 获取数据库路径
function getDatabasePath() {
  const appData = process.env.APPDATA || 
    (process.platform === 'darwin' ? process.env.HOME + '/Library/Application Support' : 
     process.env.HOME + '/.config');
  return path.join(appData, 'LobsterAI', 'lobsterai.sqlite');
}

// 执行SQLite操作
async function addModels() {
  const dbPath = getDatabasePath();
  
  console.log(`数据库路径: ${dbPath}`);
  
  if (!fs.existsSync(dbPath)) {
    console.error('错误: 数据库文件不存在');
    console.log('请先启动应用一次，让数据库文件自动创建');
    process.exit(1);
  }
  
  try {
    // 使用 sql.js（与项目一致）
    const initSqlJs = require('sql.js');
    
    // 读取数据库文件
    const buffer = fs.readFileSync(dbPath);
    
    // 初始化 SQL.js
    const SQL = await initSqlJs({
      // 使用内存中的 WASM
    });
    
    // 加载数据库
    const db = new SQL.Database(buffer);
    
    // 查询配置
    const result = db.exec('SELECT value FROM kv WHERE key = "appConfig"');
    
    if (!result.length || !result[0].values.length) {
      console.error('配置不存在');
      db.close();
      return;
    }
    
    const configJson = result[0].values[0][0];
    const config = JSON.parse(configJson);
    
    // 确保 providers 和 openai 存在
    if (!config.providers) config.providers = {};
    if (!config.providers.openai) {
      config.providers.openai = {
        enabled: false,
        apiKey: '',
        baseUrl: 'https://api.openai.com',
        apiFormat: 'openai',
        models: []
      };
    }
    
    // 避免重复添加
    const existingModelIds = new Set(config.providers.openai.models.map(m => m.id));
    
    let addedCount = 0;
    newModels.forEach(model => {
      if (!existingModelIds.has(model.id)) {
        config.providers.openai.models.push(model);
        addedCount++;
        console.log(`添加模型: ${model.name} (${model.id})`);
      } else {
        console.log(`跳过已存在的模型: ${model.name}`);
      }
    });
    
    // 更新配置
    const updatedConfig = JSON.stringify(config);
    db.run('UPDATE kv SET value = ?, updated_at = ? WHERE key = "appConfig"', [updatedConfig, Date.now()]);
    
    // 保存到文件
    const outputBuffer = db.export();
    fs.writeFileSync(dbPath, Buffer.from(outputBuffer));
    
    db.close();
    
    console.log(`\n成功添加 ${addedCount} 个模型到数据库`);
    console.log('请重启应用以生效');
    
  } catch (e) {
    console.error('错误:', e);
    console.error(e.stack);
    process.exit(1);
  }
}

addModels();
