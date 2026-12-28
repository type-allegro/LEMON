from ..core import run
from . import leaf
from poly.plugins import extra


def walk(value):
    return leaf.LEAF + str(value) + extra.NAME
