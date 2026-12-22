"""Tests for response parsing."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest

from custom_components.ebag.api import Cart, EbagParseError, OrderSummary, Product, Profile

from .conftest import load_fixture


def test_profile() -> None:
    profile = Profile.from_api(load_fixture("profile.json"))

    assert profile.user_id == 4242
    assert profile.is_authenticated is True
    assert profile.email == "jane.doe@example.com"
    assert profile.avatar_url == "https://lh3.googleusercontent.com/a/example=s99-c"
    assert profile.order_count == 7
    assert profile.has_delivery_subscription is True
    assert profile.unseen_notifications == 2


def test_anonymous_profile_has_no_identity() -> None:
    profile = Profile.from_api(load_fixture("profile_anonymous.json"))

    assert profile.is_authenticated is False
    assert profile.user_id is None
    assert profile.avatar_url is None


@pytest.mark.parametrize("raw", [None, [], {}, {"user": []}])
def test_profile_rejects_wrong_shape(raw: object) -> None:
    with pytest.raises(EbagParseError):
        Profile.from_api(raw)


def test_order() -> None:
    order = OrderSummary.from_api(load_fixture("orders.json")["results"][0])

    assert order.order_id == "order-b"
    assert order.shipping_date == date(2026, 12, 10)
    assert order.time_slot == "от 13:00 до 14:00"
    assert order.total_eur == Decimal("45.10")


def test_order_tolerates_missing_optional_fields() -> None:
    order = OrderSummary.from_api(
        {"encrypted_id": "x", "shipping_date": "garbage", "final_amount_eur": "n/a"}
    )

    assert order.shipping_date is None
    assert order.total_eur is None
    assert order.time_slot is None


def test_order_requires_an_id() -> None:
    with pytest.raises(EbagParseError):
        OrderSummary.from_api({"shipping_date": "2026-12-10"})


def test_cart_with_items() -> None:
    cart = Cart.from_api(load_fixture("cart_filled.json"))

    assert cart.item_count == 3
    assert cart.total_eur == Decimal("6.76")
    salad, cola, mushrooms = cart.items
    assert salad.name == "Салата Кенар Руска с Шунка"
    assert salad.unit_weight_text == "400 г"
    assert (cola.quantity, cola.unit_price_eur, cola.line_total_eur) == (
        2.0,
        Decimal("1.39"),
        Decimal("2.78"),
    )
    assert mushrooms.name == "Champignons in plate"  # falls back to the English name
    assert mushrooms.available is False


def test_empty_cart_has_no_total() -> None:
    cart = Cart.from_api(load_fixture("cart_empty.json"))

    assert cart.item_count == 0
    assert cart.total_eur is None


def test_cart_requires_items() -> None:
    with pytest.raises(EbagParseError):
        Cart.from_api({"id": 1})


@pytest.mark.parametrize("item", [None, {}, {"product": {}}, {"product": {"id": True}}])
def test_cart_item_requires_a_product_id(item: object) -> None:
    with pytest.raises(EbagParseError):
        Cart.from_api({"items": [item]})


def test_cart_item_has_an_image_when_the_product_has_one() -> None:
    items = Cart.from_api(load_fixture("cart_filled.json")).items

    # The picture is addressed by its image id, not by the product id (4618).
    assert items[0].image_url == "https://ebag.bg/products/images/178320/400/webp"
    assert items[0].image_id == 178320
    assert items[0].name_en == "Salad Kenar Russian with Ham"
    assert items[1].image_url is None


def test_product() -> None:
    product = Product.from_api(
        {
            "id": 414458,
            "name": "Хляб",
            "name_en": "Bread",
            "unit_weight_text": "60 г",
            "current_price_eur": "0.79",
            "is_available": True,
            "main_image_id": 163422,
        }
    )

    assert product.product_id == 414458
    assert product.price_eur == Decimal("0.79")
    assert product.available is True
    assert product.image_id == 163422
    assert product.image_url == "https://ebag.bg/products/images/163422/400/webp"


@pytest.mark.parametrize("raw", [None, [], {}, {"id": True}])
def test_product_rejects_wrong_shape(raw: object) -> None:
    with pytest.raises(EbagParseError):
        Product.from_api(raw)


@pytest.mark.parametrize(
    ("main_image_id", "expected"),
    [
        (178320, 178320),
        ("178320", 178320),
        (None, None),
        ("", None),
        (0, None),
        (True, None),
        ("x1", None),
    ],
)
def test_image_id_is_read_from_a_number_or_a_string(
    main_image_id: object, expected: int | None
) -> None:
    product = Product.from_api({"id": 5, "main_image_id": main_image_id})

    assert product.image_id == expected
    assert (product.image_url is None) == (expected is None)
    if expected is not None:
        assert f"/{expected}/" in product.image_url
        assert "/5/" not in product.image_url  # never the product id
