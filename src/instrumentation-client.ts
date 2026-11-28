import { installItemPopstateGuard } from '@/lib/item-popstate';
import { captureRouterTransitionStart } from '@sentry/nextjs';
import { initializeSentry } from '@/lib/sentry';

// Register before hydration/Next's own history listener. Inert outside an editor.
installItemPopstateGuard();
initializeSentry('browser');

export const onRouterTransitionStart = captureRouterTransitionStart;
