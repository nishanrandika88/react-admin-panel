import type { ItemStatus, Order, OrderItem, OrderStatus } from './types'

/** The moves the screen offers: "In progress" is only a way station that did nothing, so it is not offered any more (orders already in it can still go on to Ready). */
export const offeredMoves = (from: OrderStatus): OrderStatus[] => ORDER_TRANSITIONS[from].filter((s) => s !== 'cancelled' && s !== 'in_progress')

/** Allowed order moves. Mirrors public.order_transition_allowed(); the database enforces it regardless of this UI. */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  new: ['in_progress', 'ready', 'cancelled'],
  in_progress: ['ready', 'cancelled'],
  ready: ['new', 'in_progress', 'dispatched', 'cancelled'],
  dispatched: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
}

export const canTransition = (from: OrderStatus, to: OrderStatus): boolean => ORDER_TRANSITIONS[from].includes(to)
export const isFinished = (s: OrderStatus): boolean => s === 'completed' || s === 'cancelled'

/** Reasons a move cannot happen yet (empty = allowed). Same rules and wording as the database triggers. */
export function transitionBlockers(
  order: Pick<Order, 'status' | 'payment_type' | 'tracking_number' | 'cod_collected_at'> & Partial<Pick<Order, 'payment_status' | 'delivery_status'>>,
  items: Pick<OrderItem, 'status'>[],
  to: OrderStatus,
  cancelReason?: string,
): string[] {
  if (!canTransition(order.status, to)) return [`An order cannot move from ${label(order.status)} to ${label(to)}.`]
  const out: string[] = []
  const open = items.filter((i) => i.status !== 'cancelled')
  const todo = open.filter((i) => i.status === 'todo').length
  if ((to === 'in_progress' || to === 'ready') && open.length === 0) out.push('Add at least one item before starting this order.')
  if (to === 'ready' && todo > 0) out.push(`Every item must be Done before the order is Ready (${todo} still To Do).`)
  if (to === 'dispatched' && !order.tracking_number?.trim()) out.push('Enter the courier tracking / consignment number before dispatching.')
  if (to === 'dispatched' && order.payment_type === 'paid' && order.payment_status && order.payment_status !== 'paid') out.push('Verify the bank transfer before dispatching this order.')
  if (to === 'completed' && order.delivery_status === 'failed') out.push('The delivery failed. Try the delivery again, or open a return, before completing this order.')
  if (to === 'completed' && order.payment_type === 'cod' && !order.cod_collected_at) out.push('Mark the COD cash as collected before completing this order.')
  if (to === 'cancelled' && !cancelReason?.trim()) out.push('Enter a reason for cancelling.')
  return out
}

const label = (s: OrderStatus) => s.replace('_', ' ')

/** Item moves: To Do <-> Done, and either to Cancelled (terminal). */
export const ITEM_TRANSITIONS: Record<ItemStatus, ItemStatus[]> = { todo: ['done', 'cancelled'], done: ['todo', 'cancelled'], cancelled: [] }

/** Why an item's status cannot change right now (null = it can). */
export function itemChangeBlocker(orderStatus: OrderStatus, item: Pick<OrderItem, 'status'>, to: ItemStatus, activeItems: number): string | null {
  if (!ITEM_TRANSITIONS[item.status].includes(to)) return 'That change is not allowed for this item.'
  if (orderStatus === 'completed' || orderStatus === 'cancelled') return `The order is ${orderStatus}, so its items cannot be changed.`
  if (orderStatus === 'ready' || orderStatus === 'dispatched') return 'Move the order back to New before changing items.'
  if (to === 'cancelled' && activeItems <= 1) return 'This is the last open item. Cancel the whole order instead.'
  return null
}

/** Items can be added/edited only while the order is New or In progress. */
export const itemsEditable = (s: OrderStatus): boolean => s === 'new' || s === 'in_progress'
