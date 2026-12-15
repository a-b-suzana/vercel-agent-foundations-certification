"use server"

import { updateTag } from "next/cache"
import {
  ApiRequestError,
  cartAdd,
  cartGet,
  cartRemove,
  cartUpdate,
  getProductStock,
} from "./api"
import { clearCartToken, getCartToken, getOrCreateCartToken, replaceCartToken } from "./cart-token"
import type { CartWithProducts, StockInfo } from "./types"

const EMPTY_CART: CartWithProducts = {
  token: "",
  items: [],
  totalItems: 0,
  subtotal: 0,
  currency: "USD",
  createdAt: "",
  updatedAt: "",
}

/** The store answers 404 when it no longer has the cart this browser holds. */
function isMissingCart(err: unknown): boolean {
  return err instanceof ApiRequestError && err.status === 404
}

export async function getCartAction(): Promise<CartWithProducts> {
  const token = await getCartToken()
  if (!token) return EMPTY_CART
  try {
    return await cartGet(token)
  } catch (err) {
    if (isMissingCart(err)) await clearCartToken().catch(() => {})
    return EMPTY_CART
  }
}

export async function addToCartAction(
  productId: string,
  quantity: number = 1,
): Promise<CartWithProducts> {
  const token = await getOrCreateCartToken()
  let cart: CartWithProducts
  try {
    cart = await cartAdd(token, productId, quantity)
  } catch (err) {
    // A saved cart the store no longer has would make every add fail. Replace it
    // with a new one and add again, once.
    if (!isMissingCart(err)) throw err
    const fresh = await replaceCartToken()
    cart = await cartAdd(fresh, productId, quantity)
  }
  updateTag("cart")
  return cart
}

export async function updateCartItemAction(
  productId: string,
  quantity: number,
): Promise<CartWithProducts> {
  const token = await getCartToken()
  if (!token) return EMPTY_CART
  let cart: CartWithProducts
  try {
    cart = await cartUpdate(token, productId, quantity)
  } catch (err) {
    if (!isMissingCart(err)) throw err
    await clearCartToken().catch(() => {})
    return EMPTY_CART
  }
  updateTag("cart")
  return cart
}

export async function removeCartItemAction(
  productId: string,
): Promise<CartWithProducts> {
  const token = await getCartToken()
  if (!token) return EMPTY_CART
  let cart: CartWithProducts
  try {
    cart = await cartRemove(token, productId)
  } catch (err) {
    if (!isMissingCart(err)) throw err
    await clearCartToken().catch(() => {})
    return EMPTY_CART
  }
  updateTag("cart")
  return cart
}

export async function getProductStockAction(
  idOrSlug: string,
): Promise<StockInfo> {
  return getProductStock(idOrSlug)
}
