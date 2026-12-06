import DefaultTheme from 'vitepress/theme'
import type { Theme } from 'vitepress'
import IntroVideoShowcase from './components/IntroVideoShowcase.vue'
import PageBrief from './components/PageBrief.vue'
import RouteSimulator from './components/RouteSimulator.vue'
import RoutingLanding from './components/RoutingLanding.vue'
import './custom.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('IntroVideoShowcase', IntroVideoShowcase)
    app.component('PageBrief', PageBrief)
    app.component('RouteSimulator', RouteSimulator)
    app.component('RoutingLanding', RoutingLanding)
  },
} satisfies Theme
