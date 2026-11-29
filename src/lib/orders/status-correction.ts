import type { Order, OrderStatus } from '@/lib/api';
import { readOrderLifecycleV2, type LifecycleV2HandoffAction } from './lifecycle-v2';
import { deriveOrderCapabilities, statusCorrectionBlock } from './order-actions';

type CorrectionStage = 'accept' | 'kitchen' | 'ready' | 'courier' | 'complete';

interface CorrectionStep {
  stage: CorrectionStage;
  status: OrderStatus;
  labelKey: string;
  handoff?: LifecycleV2HandoffAction;
}

const accepted: CorrectionStep = { stage: 'accept', status: 'accepted', labelKey: 'statusAccepted' };
const kitchen: CorrectionStep = { stage: 'kitchen', status: 'in_kitchen', labelKey: 'inKitchen' };
const ready: CorrectionStep = { stage: 'ready', status: 'ready', labelKey: 'statusReady' };
const stepsByType: Record<Order['order_type'], CorrectionStep[]> = {
  dine_in: [accepted, kitchen, ready, { stage: 'complete', status: 'served', labelKey: 'statusServed', handoff: 'serve' }],
  pickup: [accepted, kitchen, ready, { stage: 'complete', status: 'served', labelKey: 'statusPickedUp', handoff: 'pickup' }],
  delivery: [
    accepted, kitchen,
    { stage: 'ready', status: 'ready_for_delivery', labelKey: 'statusReadyForDelivery' },
    { stage: 'courier', status: 'out_for_delivery', labelKey: 'statusOutForDelivery', handoff: 'hand_to_courier' },
    { stage: 'complete', status: 'delivered', labelKey: 'statusDelivered', handoff: 'deliver' },
  ],
};

/** Resolve a correction against the order's service type and recorded handoffs. */
export function correctionSteps(order: Order) {
  const lifecycle = readOrderLifecycleV2(order.lifecycle_v2, order.id);
  return stepsByType[order.order_type].map(step => ({
    ...step,
    current: order.status === step.status || order.order_type === 'pickup' && (
      step.stage === 'complete' && (order.status === 'picked_up' || order.status === 'received') ||
      step.stage === 'ready' && order.status === 'ready_for_pickup'
    ),
    block: statusCorrectionBlock(lifecycle, step.handoff),
  }));
}

/** List each stage once, using its precise fulfillment label when shared by the selection. */
export function bulkCorrectionChoices(orders: Order[]) {
  const types = Array.from(new Set(orders.map(order => order.order_type)));
  const stages: CorrectionStage[] = ['accept', 'kitchen', 'ready', 'courier', 'complete'];
  return stages.flatMap(stage => {
    const labels = new Set(types.flatMap(type => stepsByType[type].filter(step => step.stage === stage).map(step => step.labelKey)));
    if (!labels.size) return [];
    const [first] = Array.from(labels);
    return [{ stage, labelKey: labels.size === 1 ? first : stage === 'complete' ? 'bulkCompleted' : 'statusReady' }];
  });
}

/** Explain whether the selected stage can be applied to this reviewed order. */
export function reviewBulkCorrection(order: Order, stage: CorrectionStage) {
  const step = correctionSteps(order).find(item => item.stage === stage);
  if (!step) return { reason: 'bulkWrongType' };
  if (step.current) return { reason: 'bulkAlreadyAtStatus', step };
  if (!deriveOrderCapabilities(order, { canManage: true, canOverride: true }).canCorrectStatus) return { reason: 'bulkIneligible', step };
  return { reason: step.block, step };
}
