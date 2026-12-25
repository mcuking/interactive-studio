import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { createRouter, createWebHistory } from 'vue-router';
import App from './App.vue';
import HomeView from './views/HomeView.vue';
import StudioView from './views/StudioView.vue';
import PlayView from './views/PlayView.vue';
import './style.css';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: HomeView },
    { path: '/studio/:id', component: StudioView },
    { path: '/play/:id', component: PlayView },
    { path: '/release/:id', component: PlayView },  // 播放发布快照
  ],
});

createApp(App).use(createPinia()).use(router).mount('#app');
