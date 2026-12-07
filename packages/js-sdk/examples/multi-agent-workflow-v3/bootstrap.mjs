// Make module-load failures visible instead of leaving an unresponsive page.
document.getElementById('notice').textContent = '正在加载 SDK…';
import('./page.mjs').then(() => {
  document.getElementById('notice').textContent = '';
}).catch(error => {
  document.getElementById('notice').textContent = '页面模块加载失败，请检查浏览器控制台并刷新页面。';
  console.error('V3 module initialization failed', error);
});
