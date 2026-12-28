import json
from poly.util import helper
from poly import sub
from .sub.deep import walk


def run(value):
    return helper(json.dumps(value))


def main():
    print(walk(run(1)))
    return sub
